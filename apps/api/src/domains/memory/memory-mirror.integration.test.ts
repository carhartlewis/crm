import { createDb } from "@comp/core/db";
import type { MemoryFactRow, MemorySourceRow } from "@comp/core/memory";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Pool } from "pg";
import { Effect } from "effect";
import type { CopyOwner } from "./memory-mirror.ts";
import { prismaMemoryMirror } from "./memory-mirror-pg.ts";

/**
 * `replace`'s batched SQL on a real Postgres. It never touches the app database by default: point
 * MEMORY_TEST_DATABASE_URL at a local database with this branch's migrations. The suite skips when
 * the database or the `memory_fact` table is missing.
 */

const DATABASE_URL =
  process.env["MEMORY_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_index_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const tables = await pool.query(
      "SELECT to_regclass('public.memory_fact') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no memory_fact table");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const connected = await connect();

afterAll(async () => {
  await connected?.end();
});

const AT = "2026-11-01T10:00:00.123Z";

const source = (id: string, extra: Partial<MemorySourceRow> = {}): MemorySourceRow => ({
  id,
  kind: null,
  title: `“${id}” 'q' \\ 😀`,
  summary: null,
  status: "done",
  createdAt: AT,
  updatedAt: AT,
  ...extra,
});

const fact = (id: string, sourceId: string | null, extra: Partial<MemoryFactRow> = {}) => ({
  id,
  sourceId,
  text: `fact ${id} "NULL"\n`,
  isStatic: true,
  isLatest: true,
  isForgotten: false,
  version: 1,
  createdAt: AT,
  updatedAt: AT,
  ...extra,
});

describe.skipIf(!connected)("the memory copy on Postgres", () => {
  // SAFETY: the suite is skipped when `connected` is null, so its tests only run with a pool.
  const pool = connected as Pool;
  // Bun still runs a skipped suite's body to collect its tests, so the client is built only
  // when the suite runs.
  let mirror: ReturnType<typeof prismaMemoryMirror>;

  beforeAll(() => {
    mirror = prismaMemoryMirror(createDb(pool), pool);
  });
  const ws = `ws_test_${crypto.randomUUID()}`;
  const other = `ws_test_${crypto.randomUUID()}`;
  const owner: CopyOwner = { workspaceId: ws, companyId: null, contactId: null, dealId: null };
  const shared = `fact_${crypto.randomUUID()}`;

  afterAll(async () => {
    await pool.query("DELETE FROM workspace WHERE id = ANY($1)", [[ws, other]]);
  });

  const read = async () => {
    const sources = await pool.query("SELECT * FROM memory_source WHERE workspace_id = $1", [ws]);

    const facts = await pool.query(
      "SELECT *, xmin::text AS version_id FROM memory_fact WHERE workspace_id = $1 ORDER BY id",
      [ws],
    );

    return {
      sources: new Map(sources.rows.map((row) => [row.id, row])),
      facts: new Map(facts.rows.map((row) => [row.id, row])),
    };
  };

  test("writes, skips unchanged rows, updates, deletes and leaves other memories' facts", async () => {
    await pool.query(
      `INSERT INTO workspace (id, name, slug, website, "createdAt")
       SELECT id, 'Test', id, 'https://test.example', now() FROM unnest($1::text[]) AS id`,
      [[ws, other]],
    );

    await Effect.runPromise(
      mirror.replace(
        { ...owner, workspaceId: other },
        { sources: [source(`${other}:s`)], facts: [fact(shared, `${other}:s`)] },
        new Date(),
      ),
    );

    const sources = Array.from({ length: 60 }, (_, i) => source(`${ws}:s${i}`));

    const facts = [
      ...Array.from({ length: 500 }, (_, i) => fact(`${ws}:f${i}`, `${ws}:s${i % 60}`)),
      fact(shared, `${ws}:s0`),
      fact(`${ws}:f0`, `${ws}:s0`, { text: "last wins" }),
    ];

    expect(
      await Effect.runPromise(
        mirror.replace(owner, { sources, facts }, new Date("2026-11-30T00:00:00Z")),
      ),
    ).toBe(0);

    let copy = await read();

    expect(copy.sources.size).toBe(60);
    expect(copy.facts.size).toBe(500);
    expect(copy.sources.get(`${ws}:s0`)).toMatchObject({
      kind: "source",
      title: `“${ws}:s0” 'q' \\ 😀`,
      summary: null,
      created_at: new Date(AT),
      synced_at: new Date("2026-11-30T00:00:00Z"),
    });
    expect(copy.facts.get(`${ws}:f0`)).toMatchObject({
      text: "last wins",
      is_static: true,
      version: 1,
    });

    const held = await pool.query("SELECT workspace_id, source_id FROM memory_fact WHERE id = $1", [
      shared,
    ]);

    expect(held.rows).toEqual([{ workspace_id: other, source_id: `${other}:s` }]);

    const first = copy;

    await Effect.runPromise(
      mirror.replace(owner, { sources, facts }, new Date("2026-12-01T00:00:00Z")),
    );
    copy = await read();

    expect([...copy.facts.values()].map((row) => row.version_id)).toEqual(
      [...first.facts.values()].map((row) => row.version_id),
    );

    const update = { sourceId: null, text: "changed", isForgotten: true, version: 2 };

    const changed = facts.flatMap((row) => {
      if (row.sourceId === `${ws}:s59` || row.id === `${ws}:f10`) return [];

      return [row.id === `${ws}:f3` ? Object.assign({}, row, update) : row];
    });

    const kept = sources.slice(0, 59);

    kept[1] = { ...source(`${ws}:s1`), summary: "now", kind: "member_note" };

    await Effect.runPromise(
      mirror.replace(owner, { sources: kept, facts: changed }, new Date("2026-12-02T00:00:00Z")),
    );
    copy = await read();

    expect(copy.sources.size).toBe(59);
    expect(copy.facts.size).toBe(491);
    expect(copy.sources.get(`${ws}:s1`)).toMatchObject({
      kind: "member_note",
      summary: "now",
      synced_at: new Date("2026-12-02T00:00:00Z"),
    });
    expect(copy.sources.get(`${ws}:s2`)?.synced_at).toEqual(new Date("2026-11-30T00:00:00Z"));
    expect(copy.facts.get(`${ws}:f3`)).toMatchObject({
      source_id: null,
      text: "changed",
      is_forgotten: true,
      version: 2,
      synced_at: new Date("2026-12-02T00:00:00Z"),
    });
    expect(copy.facts.get(`${ws}:f4`)?.synced_at).toEqual(new Date("2026-11-30T00:00:00Z"));
    // Several real round trips over hundreds of rows: the default 5 s is too close on a busy database.
  }, 30_000);
});
