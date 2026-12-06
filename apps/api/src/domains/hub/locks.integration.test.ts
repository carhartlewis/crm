import { afterAll, describe, expect, test } from "bun:test";
import { createDb } from "@comp/core/db";
import type { HubEvent } from "@comp/core/events";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect, Result } from "effect";
import { Pool } from "pg";
import { complianceServices } from "../compliance/testing.ts";
import { createMemoryComplianceFiles } from "../compliance/files-adapter.ts";
import { dropFixtures, seedWorkspace } from "../compliance/fixtures-pg.ts";
import type { DbTx } from "../../platform/txid.ts";
import { LEASE_MS } from "./core/rules.ts";
import { pgHubStore } from "./hub-store-pg.ts";
import type { ListenerCtx } from "./listener.ts";
import { tasks } from "./listeners/tasks/tasks.ts";
import { lockControls, lockEvidence } from "./writers/columns/control-columns-pg.ts";
import { hubWriters } from "./writers/index.ts";
import { OPEN_TASK_ITEMS } from "./task-items-sql.ts";
import { holdOutbox } from "./testing.ts";

/**
 * The hub's lock rules on real Postgres (spec 8.3): concurrent `tasks` deliveries plan from the
 * facts the other committed, a service that changes evidence takes the writer's lock order, and
 * a claim never hands out a delivery that a late worker has marked done. It runs only when the
 * database has the compliance tables; otherwise it skips. Point HUB_TEST_DATABASE_URL at a local
 * database with this branch's migrations.
 */

const DATABASE_URL =
  process.env["HUB_TEST_DATABASE_URL"] ??
  process.env["WORKFLOW_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const tables = await pool.query(
      "SELECT to_regclass('public.control') IS NOT NULL AND to_regclass('public.hub_delivery') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no compliance tables");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const infra = await connect();

// The suites that dispatch take turns on the shared outbox (`holdOutbox`).
const releaseOutbox = await holdOutbox(infra ? DATABASE_URL : null);

afterAll(releaseOutbox);

/** A promise and the function that settles it. */
function gate() {
  const { promise, resolve } = Promise.withResolvers<void>();

  return { open: () => resolve(), opened: promise };
}

// The suite body runs even when it is skipped, so the client exists only with a pool.
const infraDb = infra ? createDb(infra) : null;

describe.skipIf(!infra)("hub locks on Postgres", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with it set.
  const pool = infra as Pool;
  // SAFETY: `infraDb` is set whenever `infra` is, and the suite runs only with `infra` set.
  const db = infraDb as ReturnType<typeof createDb>;
  const run = crypto.randomUUID().slice(0, 8);
  const workspaceId = `ws_locks_${run}`;
  const releaseId = `release-locks-${run}`;

  const owner = {
    userId: `user_locks_${run}`,
    role: "owner" as const,
    name: "Olive Owner",
    email: `locks-${run}@fixture.example`,
  };

  afterAll(async () => {
    await dropFixtures(pool, { workspaceIds: [workspaceId], releaseId, userIds: [owner.userId] });
    await pool.end();
  });

  /** Resolves once a session of this database waits on a lock, or after two seconds. */
  async function someoneWaits() {
    for (let poll = 0; poll < 200; poll += 1) {
      // oxlint-disable-next-line no-await-in-loop -- polls one after another.
      const waiting = await pool.query(
        `SELECT 1 FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
          WHERE NOT l.granted AND a.datname = current_database() LIMIT 1`,
      );

      if ((waiting.rowCount ?? 0) > 0) return;

      // oxlint-disable-next-line no-await-in-loop -- as above.
      await Bun.sleep(10);
    }
  }

  test("seed", async () => {
    await seedWorkspace(pool, workspaceId, [owner]);
    await pool.query(
      `INSERT INTO scf_release (id, scf_version, strm_version, manifest_sha256, importer_version,
         status) VALUES ($1, '2026.3', '2026.3', 'x', 1, 'draft')`,
      [releaseId],
    );
  });

  test("two signals of one source: the delivery that plans second sees the first's facts", async () => {
    const vendorId = `ven_locks_${run}`;
    const first = createId(ID_PREFIXES.control_signal);
    const second = createId(ID_PREFIXES.control_signal);

    for (const [id, scf] of [
      [first, "IAC-02"],
      [second, "GOV-02"],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- two rows.
      await pool.query(
        `INSERT INTO control_signal (id, workspace_id, scf_control_id, source_kind, source_id,
           linked_by, outcome, severity, fix_by, source_version, observed_at)
         VALUES ($1, $2, $3, 'vendor', $4, 'rule', 'fail', 'high', now() + interval '30 days',
           'v1', now())`,
        [id, workspaceId, scf, vendorId],
      );
    }

    const event = (subjectId: string, outcome: "fail" | "pass"): HubEvent => ({
      id: createId(ID_PREFIXES.workflow_event),
      type: "control_signal.changed",
      workspaceId,
      subjectId,
      actorUserId: null,
      occurredAt: new Date(),
      payload: { sourceKind: "vendor", outcome, severity: outcome === "fail" ? "high" : null },
      depth: 0,
    });

    const decided = gate();
    const resume = gate();

    const ctxOf = (tx: DbTx, held: boolean): ListenerCtx => {
      const writers = hubWriters(tx);

      return {
        tx,
        tally: () => undefined,
        workspaceId,
        now: new Date(),
        emit: async () => {},
        writers: held
          ? {
              ...writers,
              tasks: {
                ...writers.tasks,
                apply: (scope, ops) =>
                  Effect.promise(async () => {
                    decided.open();
                    await resume.opened;
                  }).pipe(Effect.andThen(writers.tasks.apply(scope, ops))),
              },
            }
          : writers,
      };
    };

    // Delivery A reads `fail` and decides, then waits before it writes.
    const a = db.transaction((tx) =>
      Effect.runPromise(tasks.apply([event(first, "fail")], undefined, ctxOf(tx, true))),
    );

    await decided.opened;

    // The source passes; delivery B for the other signal runs while A has not written.
    await pool.query(
      `UPDATE control_signal SET outcome = 'pass', severity = NULL, fix_by = NULL
        WHERE workspace_id = $1 AND source_id = $2`,
      [workspaceId, vendorId],
    );

    const b = db.transaction((tx) =>
      Effect.runPromise(tasks.apply([event(second, "pass")], undefined, ctxOf(tx, false))),
    );

    await Promise.race([b, someoneWaits()]);
    resume.open();
    await Promise.all([a, b]);

    const open = await pool.query(
      `SELECT id FROM ${OPEN_TASK_ITEMS} task WHERE workspace_id = $1 AND subject_ref = $2`,
      [workspaceId, `signal:vendor:${vendorId}`],
    );

    // Every signal of the source passes, so its vendor is no open record of a task.
    expect(open.rowCount).toBe(0);
  });

  test("marking an item not applicable beside a control-state delivery: both commit", async () => {
    const controlId = createId(ID_PREFIXES.control);
    const evidenceId = createId(ID_PREFIXES.evidence);

    await pool.query(
      `INSERT INTO control (id, workspace_id, release_id, scf_id, domain_code, name, description,
         weight) VALUES ($1, $2, $3, 'IAC-02', 'IAC', 'Access', 'Access control', 5)`,
      [controlId, workspaceId, releaseId],
    );
    await pool.query(
      `INSERT INTO evidence (id, workspace_id, code, name, frequency)
       VALUES ($1, $2, 'E-IAC-01', 'Access review', 'yearly')`,
      [evidenceId, workspaceId],
    );
    await pool.query(
      "INSERT INTO evidence_control (workspace_id, evidence_id, control_id) VALUES ($1, $2, $3)",
      [workspaceId, evidenceId, controlId],
    );

    const { evidence } = complianceServices({
      db,
      hub: { record: async () => {}, wake: () => {} },
      files: createMemoryComplianceFiles(),
      now: () => new Date(),
      newId: (prefix) => createId(prefix),
    });

    const locked = gate();
    const resume = gate();

    // The delivery takes the writer's order: controls, then evidence.
    const delivery = db.transaction(async (tx) => {
      await Effect.runPromise(lockControls(tx, workspaceId, [controlId]));
      locked.open();
      await resume.opened;
      await Effect.runPromise(lockEvidence(tx, workspaceId, [evidenceId]));
    });

    await locked.opened;

    const write = Effect.runPromise(
      Effect.result(
        evidence.updateEvidence(
          { userId: owner.userId, activeWorkspaceId: workspaceId },
          evidenceId,
          { not_applicable_reason: "Not used here." },
        ),
      ),
    );

    await someoneWaits();
    resume.open();

    const [written, delivered] = await Promise.allSettled([write, delivery]);

    expect(delivered.status).toBe("fulfilled");
    expect(written.status === "fulfilled" && Result.isSuccess(written.value)).toBe(true);
  });

  test("a claim never hands out a delivery that a late worker marked done meanwhile", async () => {
    const eventId = createId(ID_PREFIXES.workflow_event);
    const deliveryId = createId(ID_PREFIXES.hub_delivery);
    const subjectKey = `user_locks_${run}`;

    await pool.query(
      `INSERT INTO workflow_event (id, workspace_id, type, subject_id, payload, processed_at)
       VALUES ($1, $2, 'member.joined', $3, '{}', now())`,
      [eventId, workspaceId, subjectKey],
    );
    await pool.query(
      `INSERT INTO hub_delivery (id, workspace_id, event_id, listener, subject_key)
       VALUES ($1, $2, $3, 'people-directory', $4)`,
      [deliveryId, workspaceId, eventId, subjectKey],
    );

    const store = pgHubStore(pool, db);
    const key = { listener: "people-directory", workspaceId, subjectKey };
    const start = new Date();
    const lease = new Date(start.getTime() + LEASE_MS);

    expect((await Effect.runPromise(store.claimDeliveries(key, 50, start, lease))).kind).toBe(
      "claimed",
    );

    // The first worker finishes after its lease: its done mark is written, not yet committed.
    const late = await pool.connect();

    await late.query("BEGIN");
    await late.query(
      `UPDATE hub_delivery SET status = 'done', finished_at = now(), leased_until = NULL
        WHERE id = $1 AND status = 'running' AND leased_until = $2`,
      [deliveryId, lease],
    );

    // A second worker claims once the lease has ended.
    const after = new Date(start.getTime() + LEASE_MS + 60_000);

    const claim = Effect.runPromise(
      store.claimDeliveries(key, 50, after, new Date(after.getTime() + LEASE_MS)),
    );

    await someoneWaits();
    await late.query("COMMIT");
    late.release();

    expect((await claim).kind).not.toBe("claimed");

    const row = await pool.query("SELECT status, attempts FROM hub_delivery WHERE id = $1", [
      deliveryId,
    ]);

    expect(row.rows[0]).toEqual({ status: "done", attempts: 1 });
  });
});
