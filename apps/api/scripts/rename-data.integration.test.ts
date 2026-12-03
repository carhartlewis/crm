import { afterAll, describe, expect, test } from "bun:test";
import ops from "@comp/core/migrations/rename-comp" with { type: "json" };
import { decodeDefinition, type WorkflowDefinition } from "@comp/workflows/definition";
import { RETIRED_PRESETS } from "@comp/workflows/presets";
import { Client } from "pg";

/**
 * The `rename_comp` data migration (spec 4.1, step 2) on fixture rows. It runs the migration's
 * emitted SQL against temporary tables, so it needs only a local Postgres (the `turbo dev`
 * infra) and skips without one.
 */

const DATABASE_URL =
  process.env["RENAME_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/postgres";

interface Statement {
  readonly sql: string;
  readonly params: readonly unknown[];
}

interface Operation {
  readonly id: string;
  readonly precheck: readonly Statement[];
  readonly execute: readonly Statement[];
  readonly postcheck: readonly Statement[];
}

const TABLES = [
  `CREATE TEMP TABLE "oauthClient" (id text, "clientId" text)`,
  `CREATE TEMP TABLE "oauthAccessToken" (id text, "clientId" text)`,
  `CREATE TEMP TABLE "oauthRefreshToken" (id text, "clientId" text)`,
  `CREATE TEMP TABLE "oauthConsent" (id text, "clientId" text)`,
  `CREATE TEMP TABLE "oauthClientResource" (id text, "clientId" text)`,
  `CREATE TEMP TABLE workflow_version (id text, definition jsonb)`,
  `CREATE TEMP TABLE workflow (id text, draft_definition jsonb, draft_graph jsonb, updated_at timestamptz)`,
  `CREATE TEMP TABLE workflow_draft_checkpoint (id text, definition jsonb)`,
  `CREATE TEMP TABLE "user" (id text, image text)`,
  `CREATE TEMP TABLE workspace (id text, logo text)`,
  `CREATE TEMP TABLE vendor (id text, logo text, updated_at timestamptz)`,
  `CREATE TEMP TABLE contact (id text, image_url text, updated_at timestamptz)`,
  `CREATE TEMP TABLE company (id text, logo_url text, logo_dark_url text, icon_url text, icon_dark_url text, updated_at timestamptz)`,
];

/** A definition as the CRM stored it: the old grant kind and step SDK names of 4.1 row 8. */
function oldNames(definition: WorkflowDefinition): string {
  return JSON.stringify(definition)
    .replaceAll('"kind":"comp"', '"kind":"crm"')
    .replaceAll("{ inputs, comp }", "{ inputs, crm }")
    .replaceAll(/\bcomp\.(tools|apps|wait|emit|skip|retry|log)\b/g, "crm.$1")
    .replaceAll("CompError", "CrmError");
}

/** The migration's SQL, pointed at this session's temporary tables. */
const local = (sql: string) => sql.replaceAll('"public".', "pg_temp.");

async function connect() {
  const client = new Client({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    await client.connect();

    return client;
  } catch {
    await client.end().catch(() => undefined);

    return null;
  }
}

const client = await connect();

const OPERATIONS: readonly Operation[] = ops;

afterAll(async () => {
  await client?.end();
});

describe.skipIf(!client)("rename_comp data migration", () => {
  // SAFETY: the suite is skipped when `client` is null, so its tests only run with it set.
  const db = client as Client;

  test("renames grant kinds, step SDK names and bucket paths, and every definition parses", async () => {
    // oxlint-disable-next-line no-await-in-loop -- one statement after another on one client.
    for (const table of TABLES) await db.query(table);

    const definitions = RETIRED_PRESETS.map((preset) => preset.definition);

    const withCode = definitions.filter((definition) =>
      definition.nodes.some((node) => node.code?.includes("{ inputs, comp }")),
    );

    expect(withCode.length).toBeGreaterThan(0);

    for (const [index, definition] of definitions.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await db.query("INSERT INTO workflow_version VALUES ($1, $2::jsonb)", [
        `v${index}`,
        oldNames(definition),
      ]);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await db.query("INSERT INTO workflow VALUES ($1, $2::jsonb, $2::jsonb, $3)", [
        `w${index}`,
        oldNames(definition),
        "2026-01-01T00:00:00Z",
      ]);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await db.query("INSERT INTO workflow_draft_checkpoint VALUES ($1, $2::jsonb)", [
        `c${index}`,
        oldNames(definition),
      ]);
    }

    await db.query(`INSERT INTO workflow VALUES ('empty', NULL, '{"nodes":[]}', NULL)`);
    await db.query(`INSERT INTO "oauthClient" VALUES ('1', 'crm-agent'), ('2', 'comp-agent')`);
    await db.query(`INSERT INTO "oauthAccessToken" VALUES ('1', 'crm-agent')`);
    await db.query(
      `INSERT INTO "user" VALUES ('local', 'http://127.0.0.1:59000/crm/public/users/u/avatar?v=1'),
        ('blob', 'https://store.public.blob.vercel-storage.com/users/u/avatar'),
        ('none', NULL)`,
    );
    await db.query(
      `INSERT INTO workspace VALUES ('w', 'http://127.0.0.1:59000/crm/public/favicons/acme.com')`,
    );
    await db.query(
      `INSERT INTO company VALUES ('c', 'http://127.0.0.1:59000/crm/public/logos/a', NULL,
        'https://example.com/crm/icon.png', NULL, '2026-01-01T00:00:00Z')`,
    );

    for (const operation of OPERATIONS) {
      // oxlint-disable-next-line no-await-in-loop -- the migration's statements, in order.
      for (const step of operation.execute) await db.query(local(step.sql), [...step.params]);

      for (const check of operation.postcheck) {
        // oxlint-disable-next-line no-await-in-loop -- as above.
        const result = await db.query<{ ok: boolean }>(local(check.sql), [...check.params]);

        expect({ operation: operation.id, ok: result.rows[0]?.ok }).toEqual({
          operation: operation.id,
          ok: true,
        });
      }
    }

    const stored = [
      ...(await db.query<{ value: unknown }>("SELECT definition AS value FROM workflow_version"))
        .rows,
      ...(
        await db.query<{ value: unknown }>(
          "SELECT draft_definition AS value FROM workflow WHERE id <> 'empty'",
        )
      ).rows,
      ...(
        await db.query<{ value: unknown }>(
          "SELECT definition AS value FROM workflow_draft_checkpoint",
        )
      ).rows,
    ];

    expect(stored).toHaveLength(definitions.length * 3);

    for (const { value } of stored) {
      const decoded = decodeDefinition(value);

      expect(decoded.ok ? [] : decoded.problems).toEqual([]);
    }

    const versions = await db.query<{ id: string; value: unknown }>(
      "SELECT id, definition AS value FROM workflow_version ORDER BY id",
    );

    for (const row of versions.rows)
      expect(row.value).toEqual(JSON.parse(JSON.stringify(definitions[Number(row.id.slice(1))])));

    const drafts = await db.query<{ graph: string; updated: Date | null }>(
      "SELECT draft_graph::text AS graph, updated_at AS updated FROM workflow WHERE id <> 'empty'",
    );

    for (const row of drafts.rows) {
      expect(row.graph).not.toContain('"kind": "crm"');
      expect(row.updated?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    }

    const clients = await db.query<{ clientId: string }>(`SELECT "clientId" FROM "oauthClient"`);
    const tokens = await db.query(`SELECT 1 FROM "oauthAccessToken"`);

    expect(clients.rows.map((row) => row.clientId)).toEqual(["comp-agent"]);
    expect(tokens.rowCount).toBe(0);

    const images = await db.query<{ id: string; image: string | null }>(
      `SELECT id, image FROM "user" ORDER BY id`,
    );

    expect(images.rows).toEqual([
      { id: "blob", image: "https://store.public.blob.vercel-storage.com/users/u/avatar" },
      { id: "local", image: "http://127.0.0.1:59000/comp/public/users/u/avatar?v=1" },
      { id: "none", image: null },
    ]);

    const logos = await db.query<{ logo: string }>("SELECT logo FROM workspace");

    const company = await db.query<{ logo: string; icon: string }>(
      "SELECT logo_url AS logo, icon_url AS icon FROM company",
    );

    expect(logos.rows[0]?.logo).toBe("http://127.0.0.1:59000/comp/public/favicons/acme.com");
    expect(company.rows[0]).toEqual({
      logo: "http://127.0.0.1:59000/comp/public/logos/a",
      icon: "https://example.com/crm/icon.png",
    });
  });

  test("a second run finds nothing to do", async () => {
    for (const operation of OPERATIONS)
      for (const check of operation.precheck) {
        // oxlint-disable-next-line no-await-in-loop -- one check after another on one client.
        const result = await db.query<{ ok: boolean }>(local(check.sql), [...check.params]);

        expect({ operation: operation.id, work: result.rows[0]?.ok }).toEqual({
          operation: operation.id,
          work: false,
        });
      }
  });
});
