import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createDb } from "@comp/core/db";
import type { HubEventInput } from "@comp/core/events";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect } from "effect";
import { Pool } from "pg";
import type { HubRecordInput } from "../hub/hub-store.ts";
import { dropFixtures, seedWorkspace } from "../compliance/fixtures-pg.ts";
import { isSealed } from "./credentials.ts";
import { pgConnectionStore } from "./connections-store-pg.ts";
import { fakeSts, type FakeRole, memoryConnections } from "./testing.ts";

/**
 * The Prisma 8 connection store on local Postgres (spec 9.1.3): the phase 2 columns, the partial
 * unique indexes, `slack_member`, and a connect through the real store. It runs only when the
 * database has the phase 2 tables; otherwise it skips.
 */

const DATABASE_URL =
  process.env["COMPLIANCE_TEST_DATABASE_URL"] ??
  process.env["HUB_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const tables = await pool.query(
      "SELECT to_regclass('public.slack_member') IS NOT NULL AND to_regclass('public.vendor_scan') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no phase 2 tables");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const infra = await connect();

// The suite body runs even when it is skipped, so the client exists only with a pool.
const infraDb = infra ? createDb(infra) : null;

describe.skipIf(!infra)("connections on Postgres", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with it set.
  const pool = infra as Pool;
  // SAFETY: `infraDb` is set whenever `infra` is, and the suite runs only with `infra` set.
  const db = infraDb as ReturnType<typeof createDb>;
  const run = crypto.randomUUID().slice(0, 8);
  const workspaceId = `ws_cnx_${run}`;
  const owner = `user_cnx_owner_${run}`;
  const member = `user_cnx_member_${run}`;
  const recorded: HubRecordInput[] = [];
  let wakes = 0;

  const store = pgConnectionStore(db, {
    record: async (_tx, event) => {
      recorded.push(event);
    },
    wake: () => {
      wakes += 1;
    },
  });

  /** One store transaction, as a Promise; a refused write rejects. */
  const transact = <A, E>(use: Parameters<typeof store.transact<A, E, never>>[0]) =>
    Effect.runPromise(store.transact(use));

  // Seeds in beforeAll: the suite body also runs when the suite is skipped.
  beforeAll(() =>
    seedWorkspace(pool, workspaceId, [
      { userId: owner, role: "owner", name: "Olive", email: `olive-${run}@example.com` },
      { userId: member, role: "member", name: "Mo", email: `mo-${run}@example.com` },
    ]),
  );

  afterAll(async () => {
    await dropFixtures(pool, {
      workspaceIds: [workspaceId],
      releaseId: `none-${run}`,
      userIds: [owner, member],
    });
    await pool.end();
  });

  test("connects AWS through the store: one sealed workspace row, its vendor and the event", async () => {
    const roles: FakeRole[] = [];
    const { service, run: exec } = memoryConnections({}, { store, sts: fakeSts(roles) });
    const actor = { userId: owner, activeWorkspaceId: workspaceId };

    const started = await exec(service.startPersonal(actor, { integration: "aws" }));

    if (started.kind !== "aws-role") throw new Error("Expected an aws-role start");

    const externalId =
      /"sts:ExternalId": "([A-Za-z0-9_-]+)"/.exec(started.cloudshell_script)?.[1] ?? "";

    const role = "arn:aws:iam::123456789012:role/CompAI-VendorAccess-x";

    roles.push({ arn: role, externalId });

    // Started without a vendor: the save adds the AWS vendor in review.
    const saved = await exec(
      service.complete(actor, started.connection_id, { kind: "aws-role", role_arn: role }),
    );

    const rows = await pool.query(
      `SELECT c.id, c.key, c.account_key, c.user_id, c.status, c.scan_interval_minutes, c.credentials,
              v.name AS vendor, v.status AS vendor_status
         FROM connection c JOIN vendor v ON v.id = c.vendor_id WHERE c.workspace_id = $1`,
      [workspaceId],
    );

    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]).toMatchObject({
      id: saved.connection_id,
      key: "aws",
      account_key: "123456789012",
      user_id: null,
      status: "active",
      scan_interval_minutes: 1440,
      vendor: "AWS",
      vendor_status: "in_review",
    });
    expect(isSealed(rows.rows[0]?.credentials ?? "")).toBe(true);
    expect(recorded.map((event: HubEventInput) => event.type)).toEqual(["vendor.connected"]);
    expect(wakes).toBe(1);

    // Needs reconnect, once.
    await exec(service.lost(saved.connection_id, "assume_failed", "AWS refused the role."));
    await exec(service.lost(saved.connection_id, "assume_failed", "AWS refused the role."));

    const lost = await pool.query("SELECT status, last_error FROM connection WHERE id = $1", [
      saved.connection_id,
    ]);

    expect(lost.rows[0]).toEqual({
      status: "needs_reconnect",
      last_error: "AWS refused the role.",
    });
    expect(recorded.filter((event) => event.type === "vendor.connection_lost")).toHaveLength(1);

    await exec(service.disconnect(actor, saved.connection_id));

    const left = await pool.query(
      "SELECT count(*)::int AS n FROM connection WHERE workspace_id = $1",
      [workspaceId],
    );

    expect(left.rows[0]?.n).toBe(0);
  });

  test("the partial unique indexes: one workspace key, one personal row per member and entry", async () => {
    const vendorId = createId(ID_PREFIXES.vendor);
    const now = new Date();

    await pool.query(
      "INSERT INTO vendor (id, workspace_id, name, domain, integration) VALUES ($1, $2, 'Granola', 'granola.ai', 'granola')",
      [vendorId, workspaceId],
    );

    const row = (id: string, userId: string | null, key: string) => ({
      id,
      workspaceId,
      vendorId,
      integration: "granola",
      userId,
      key,
      accountKey: userId ? "" : id,
      access: "read" as const,
      status: "active" as const,
      lastError: null,
      credentials: "v1.a.b",
      scanIntervalMinutes: null,
      nextScanAt: null,
      lastScanAt: null,
      connectedById: userId,
      createdAt: now,
      updatedAt: now,
    });

    await transact((tx) => tx.insert(row(createId(ID_PREFIXES.connection), member, "granola")));
    // Another member's personal row and a workspace row may share the key.
    await transact((tx) => tx.insert(row(createId(ID_PREFIXES.connection), owner, "granola")));
    await transact((tx) => tx.insert(row(createId(ID_PREFIXES.connection), null, "granola")));

    await expect(
      transact((tx) => tx.insert(row(createId(ID_PREFIXES.connection), member, "granola"))),
    ).rejects.toThrow();
    await expect(
      transact((tx) => tx.insert(row(createId(ID_PREFIXES.connection), null, "granola"))),
    ).rejects.toThrow();

    const { result } = await transact((tx) => tx.connections(workspaceId));

    expect(result.filter((connection) => connection.vendorId === vendorId)).toHaveLength(3);

    // A phase 1 value is found for sealing again; the sealed rows are not.
    const legacy = createId(ID_PREFIXES.connection);

    await transact((tx) => tx.insert({ ...row(legacy, null, "granola-2"), credentials: "0a1b" }));

    const { result: unsealed } = await transact((tx) => tx.unsealedIds("", 100_000));
    const ours = new Set(result.map((connection) => connection.id));

    expect(unsealed).toContain(legacy);
    expect(unsealed.filter((id) => ours.has(id))).toEqual([]);
  });

  test("slack_member keeps one member per Slack user", async () => {
    const team = `T${run.toUpperCase().replaceAll(/[^A-Z0-9]/g, "")}`;
    const createdAt = new Date();

    await transact((tx) =>
      tx.linkSlackMember({
        workspaceId,
        userId: member,
        teamId: team,
        slackUserId: "U1",
        createdAt,
      }),
    );
    await transact((tx) =>
      tx.linkSlackMember({
        workspaceId,
        userId: owner,
        teamId: team,
        slackUserId: "U1",
        createdAt,
      }),
    );

    const { result: links } = await transact((tx) => tx.slackMembers(team, "U1"));

    expect(links.map((link) => link.userId)).toEqual([owner]);

    const { result: removed } = await transact((tx) => tx.unlinkSlackMember(workspaceId, owner));

    expect(removed).toBe(true);
  });
});
