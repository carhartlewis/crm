import { afterAll, describe, expect, test } from "bun:test";
import { createDb } from "@comp/core/db";
import { DEDUPE_KEYS, type HubEvent } from "@comp/core/events";
import type { HubListener } from "@comp/core/events/listener";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { createMemoryKv } from "@comp/core/kv";
import { materializePlan, retiredPresetByKey } from "@comp/workflows/presets";
import { RedisClient } from "bun";
import { Effect } from "effect";
import { Pool } from "pg";
import { makeRunner } from "../../platform/runtime.ts";
import type { DbTx } from "../../platform/txid.ts";
import { pgWorkflowStore } from "../workflows/workflow-store-pg.ts";
import { LEASE_MS } from "./core/rules.ts";
import { createHubQueue, startHubWorker } from "./hub-bullmq.ts";
import { pgHubStore } from "./hub-store-pg.ts";
import type { DeliveryKey } from "./hub-store.ts";
import { holdOutbox, makeTestHub } from "./testing.ts";

/**
 * The hub against real Postgres and Redis (spec 14): the claims with `FOR UPDATE SKIP LOCKED`
 * and advisory locks, a crash between claim and apply, one event's run and delivery, and two
 * concurrent deliveries that recompute one control. It runs only when the local infrastructure
 * is up and the database has the hub tables; otherwise it skips. Point HUB_TEST_DATABASE_URL (or
 * WORKFLOW_TEST_DATABASE_URL) at a local database with this branch's migrations.
 */

const DATABASE_URL =
  process.env["HUB_TEST_DATABASE_URL"] ??
  process.env["WORKFLOW_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

const REDIS_URL = process.env["WORKFLOW_TEST_REDIS_URL"] ?? "redis://localhost:56379/1";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const tables = await pool.query(
      "SELECT to_regclass('public.hub_delivery') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no hub tables");

    const redis = new RedisClient(REDIS_URL, { connectionTimeout: 1000, autoReconnect: false });

    await redis.send("PING", []);
    redis.close();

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

afterAll(async () => {
  await infra?.end();
});

type Listener = HubListener<DbTx, Record<never, never>, unknown>;

/** A control whose state follows its failing signals, recomputed under the row lock (spec 8.3). */
const controlState: Listener = {
  id: "test-control-state",
  version: 1,
  events: ["control_signal.changed"],
  emits: ["control.state_changed"],
  apply: (events, _prepared, ctx) =>
    Effect.promise(async () => {
      const { tx } = ctx;

      for (const event of events) {
        // oxlint-disable-next-line no-await-in-loop -- one event after another, in order.
        const [control] = await tx.query(
          tx.raw.sql`SELECT c.id, c.state FROM control c
              JOIN control_signal s ON s.workspace_id = c.workspace_id AND s.scf_control_id = c.scf_id
             WHERE s.id = ${event.subjectId}
             ORDER BY c.id FOR UPDATE OF c`
            .returnsRow({ id: "pg/text@1", state: "pg/text@1" })
            .build(),
        );

        if (!control) continue;

        // Long enough for the other delivery to wait on the lock.
        // oxlint-disable-next-line no-await-in-loop -- as above.
        await tx.execute(tx.raw.sql`SELECT pg_sleep(0.2)`.affectedCount().build());

        // oxlint-disable-next-line no-await-in-loop -- as above.
        const [updated] = await tx.query(
          tx.raw.sql`UPDATE control c
                SET open_signals = (SELECT count(*) FROM control_signal s
                                     WHERE s.workspace_id = c.workspace_id
                                       AND s.scf_control_id = c.scf_id AND s.outcome = 'fail'),
                    state = CASE WHEN EXISTS (SELECT 1 FROM control_signal s
                                     WHERE s.workspace_id = c.workspace_id
                                       AND s.scf_control_id = c.scf_id AND s.outcome = 'fail')
                                 THEN 'failing' ELSE 'incomplete' END,
                    state_changed_at = clock_timestamp()
              WHERE c.id = ${control.id}
              RETURNING c.state, c.state_changed_at::text AS changed_at`
            .returnsRow({ state: "pg/text@1", changed_at: "pg/text@1" })
            .build(),
        );

        if (!updated || updated.state === control.state) continue;

        // oxlint-disable-next-line no-await-in-loop -- as above.
        await ctx.emit({
          type: "control.state_changed",
          subjectId: control.id,
          payload: {
            from: control.state === "failing" ? "failing" : "incomplete",
            to: updated.state === "failing" ? "failing" : "incomplete",
          },
          dedupeKey: DEDUPE_KEYS.state(control.id, new Date(updated.changed_at)),
        });
      }
    }),
};

/** Counts what it applied, once per commit, by an event written in the same transaction. */
const counter: Listener = {
  id: "test-counter",
  version: 1,
  events: ["company.created", "control.updated"],
  emits: ["control.state_changed"],
  apply: (events, _prepared, ctx) =>
    Effect.promise(async () => {
      for (const event of events.filter((entry) => entry.type === "control.updated")) {
        // oxlint-disable-next-line no-await-in-loop -- one event after another.
        await ctx.emit({
          type: "control.state_changed",
          subjectId: event.subjectId,
          payload: { from: "incomplete", to: "passing" },
          dedupeKey: `test:${event.id}`,
        });
      }
    }),
};

// The suite body runs even when it is skipped, so the client exists only with a pool.
const infraDb = infra ? createDb(infra) : null;

describe.skipIf(!infra)("the hub on Postgres and Redis", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with it set.
  const pool = infra as Pool;
  // SAFETY: `infraDb` is set whenever `infra` is, and the suite runs only with `infra` set.
  const db = infraDb as ReturnType<typeof createDb>;
  const workspaceId = `ws_test_${crypto.randomUUID()}`;
  const releaseId = `test-release-${crypto.randomUUID()}`;
  let offset = 0;
  const delivers: DeliveryKey[] = [];
  const runs: string[] = [];

  const store = pgHubStore(pool, db);

  const hub = makeTestHub({
    store,
    listeners: [controlState, counter],
    writers: () => ({}),
    jobs: {
      deliver: (key) =>
        Effect.sync(() => {
          delivers.push(key);
        }),
      reconcile: () => Effect.void,
      wake: () => Effect.void,
    },
    runs: {
      run: (runId) =>
        Effect.sync(() => {
          runs.push(runId);
        }),
    },
    now: () => Date.now() + offset,
  });

  const ownEvents = async (type: string) =>
    (
      await pool.query<{ id: string; payload: { from: string; to: string }; depth: number }>(
        "SELECT id, payload, depth FROM workflow_event WHERE workspace_id = $1 AND type = $2",
        [workspaceId, type],
      )
    ).rows;

  const ownDeliveries = async () =>
    (
      await pool.query<{ listener: string; status: string; attempts: number; subject_key: string }>(
        `SELECT listener, status, attempts, subject_key FROM hub_delivery
          WHERE workspace_id = $1 ORDER BY created_at, id`,
        [workspaceId],
      )
    ).rows;

  afterAll(async () => {
    // Only the rows this test wrote; the workspace cascades to every hub and workflow table.
    await pool.query("DELETE FROM workflow_event WHERE workspace_id = $1", [workspaceId]);
    await pool.query("DELETE FROM workspace WHERE id = $1", [workspaceId]);
    await pool.query("DELETE FROM scf_release WHERE id = $1", [releaseId]);
  });

  test("an API write's event gives one workflow run and one delivery, once", async () => {
    await pool.query(
      `INSERT INTO workspace (id, name, slug, website, "createdAt") VALUES ($1, 'Test', $1, 'https://test.example', now())`,
      [workspaceId],
    );

    const preset = retiredPresetByKey("research-company");

    if (!preset) throw new Error("preset");

    const workflows = pgWorkflowStore(pool, createMemoryKv(), () =>
      createId(ID_PREFIXES.workflow_event),
    );

    await Effect.runPromise(
      workflows.materialize(
        materializePlan(preset, workspaceId, {
          newId: (kind) =>
            createId(
              kind === "workflow"
                ? ID_PREFIXES.workflow
                : kind === "workflowVersion"
                  ? ID_PREFIXES.workflow_version
                  : ID_PREFIXES.workflow_trigger,
            ),
          now: new Date(),
        }),
      ),
    );

    const companyId = createId(ID_PREFIXES.company);

    // In the write's own transaction, as `RecordTx.event` does.
    await db.transaction((tx) =>
      hub.recordIn(tx, {
        workspaceId,
        type: "company.created",
        subjectId: companyId,
        payload: {},
      }),
    );

    // Two dispatchers at once: one run and one delivery.
    await Promise.all([hub.dispatch(), hub.dispatch()]);

    const run = await pool.query<{ id: string; event_id: string }>(
      "SELECT id, event_id FROM workflow_run WHERE workspace_id = $1",
      [workspaceId],
    );

    expect(run.rowCount).toBe(1);
    expect(runs).toContain(String(run.rows[0]?.id));
    expect(await ownDeliveries()).toEqual([
      { listener: "test-counter", status: "pending", attempts: 0, subject_key: companyId },
    ]);

    const [event] = (
      await pool.query<{ id: string; processed: boolean }>(
        "SELECT id, processed_at IS NOT NULL AS processed FROM workflow_event WHERE workspace_id = $1",
        [workspaceId],
      )
    ).rows;

    expect(event).toEqual({ id: String(run.rows[0]?.event_id), processed: true });

    await pool.query("UPDATE workflow_run SET status = 'canceled' WHERE workspace_id = $1", [
      workspaceId,
    ]);
  });

  test("two deliver jobs for one key take turns under the advisory lock", async () => {
    const key: DeliveryKey = {
      listener: "test-counter",
      workspaceId,
      subjectKey: String((await ownDeliveries())[0]?.subject_key),
    };

    const outcomes = await Promise.all([hub.deliver(key), hub.deliver(key)]);

    // The second waits for the first's claim, then finds its row running (or already done).
    expect(outcomes.filter((outcome) => outcome === "done")).toEqual(["done"]);
    expect(outcomes.filter((outcome) => outcome === "busy" || outcome === "idle")).toHaveLength(1);
    expect((await ownDeliveries())[0]).toMatchObject({ status: "done", attempts: 1 });
  });

  test("a crash between claim and apply loses nothing and duplicates nothing", async () => {
    const controlId = createId(ID_PREFIXES.control);
    const key: DeliveryKey = { listener: "test-counter", workspaceId, subjectKey: controlId };

    await hub.recordNow([
      { workspaceId, type: "control.updated", subjectId: controlId, payload: { change: "status" } },
    ]);
    await hub.dispatch();

    // A worker claims the row and dies before its apply transaction.
    const at = new Date(Date.now());

    const claim = await Effect.runPromise(
      store.claimDeliveries(key, 50, at, new Date(at.getTime() + LEASE_MS)),
    );

    expect(claim.kind).toBe("claimed");
    expect(await hub.deliver(key)).toBe("busy");

    // The lease ends; repair returns the row, and the next job applies it once.
    offset = LEASE_MS + 1000;
    expect((await hub.repair()).leases).toBeGreaterThanOrEqual(1);
    expect(await hub.deliver(key)).toBe("done");
    expect(await hub.deliver(key)).toBe("idle");

    if (claim.kind !== "claimed") throw new Error("claim");

    // The dead worker's late commit is refused: its lease is gone.
    expect(
      await Effect.runPromise(
        store.completeDeliveries(
          claim.rows.map((row) => row.id),
          claim.lease,
          () => Effect.succeed(null),
        ),
      ),
    ).toEqual({ kind: "lost" });

    offset = 0;

    const emitted = await ownEvents("control.state_changed");

    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.depth).toBe(1);
    expect((await ownDeliveries()).filter((row) => row.subject_key === controlId)).toEqual([
      { listener: "test-counter", status: "done", attempts: 2, subject_key: controlId },
    ]);
  });

  test("two concurrent deliveries with different subjects on one control: both changes, one state change", async () => {
    await pool.query(
      `INSERT INTO scf_release (id, scf_version, strm_version, manifest_sha256, importer_version)
       VALUES ($1, 'test', 'test', 'test', 0)`,
      [releaseId],
    );

    const controlId = createId(ID_PREFIXES.control);

    await pool.query(
      `INSERT INTO control (id, workspace_id, release_id, scf_id, domain_code, name, description, weight)
       VALUES ($1, $2, $3, 'TST-01', 'TST', 'Test control', '', 1)`,
      [controlId, workspaceId, releaseId],
    );

    const signals = [createId(ID_PREFIXES.control_signal), createId(ID_PREFIXES.control_signal)];

    for (const [index, id] of signals.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one signal after another.
      await pool.query(
        `INSERT INTO control_signal (id, workspace_id, scf_control_id, source_kind, source_id,
           linked_by, outcome, severity, source_version, observed_at)
         VALUES ($1, $2, 'TST-01', 'policy', $3, 'rule', 'fail', 'high', 'v1', now())`,
        [id, workspaceId, `pol_${index}`],
      );
    }

    await hub.recordNow(
      signals.map((id) => ({
        workspaceId,
        type: "control_signal.changed" as const,
        subjectId: id,
        payload: {
          sourceKind: "policy" as const,
          outcome: "fail" as const,
          severity: "high" as const,
        },
      })),
    );
    await hub.dispatch();

    const outcomes = await Promise.all(
      signals.map((id) =>
        hub.deliver({ listener: "test-control-state", workspaceId, subjectKey: id }),
      ),
    );

    expect(outcomes).toEqual(["done", "done"]);

    const control = await pool.query<{ state: string; open_signals: number }>(
      "SELECT state, open_signals FROM control WHERE id = $1",
      [controlId],
    );

    expect(control.rows[0]).toEqual({ state: "failing", open_signals: 2 });

    const changed = (await ownEvents("control.state_changed")).filter(
      (event) => event.payload.to === "failing",
    );

    expect(changed.map((event) => event.payload)).toEqual([{ from: "incomplete", to: "failing" }]);
  });

  test("the clock records once per window, and the hub queue deduplicates its jobs", async () => {
    const acceptanceRisk = createId(ID_PREFIXES.risk);
    const acceptance = createId(ID_PREFIXES.risk_acceptance);

    await pool.query("INSERT INTO risk (id, workspace_id, title) VALUES ($1, $2, 'Test risk')", [
      acceptanceRisk,
      workspaceId,
    ]);
    await pool.query(
      `INSERT INTO risk_acceptance (id, workspace_id, risk_id, residual_likelihood, residual_impact,
         expires_at, created_at)
       VALUES ($1, $2, $3, 1, 1, now() - interval '1 minute', now() - interval '30 days')`,
      [acceptance, workspaceId, acceptanceRisk],
    );

    await hub.clock();
    await hub.clock();

    expect(await ownEvents("risk_acceptance.expired")).toHaveLength(1);

    const prefix = `comp-test-${workspaceId}`;
    const { queue, jobs } = createHubQueue(REDIS_URL, prefix);

    try {
      const key: DeliveryKey = { listener: "test-counter", workspaceId, subjectKey: "s" };

      await Effect.runPromise(
        Effect.all([jobs.wake(), jobs.wake(), jobs.deliver(key, 60_000), jobs.deliver(key, 1000)], {
          discard: true,
        }),
      );

      const waiting = await queue.getWaiting();
      const delayed = await queue.getDelayed();

      expect(waiting.map((job) => job.name)).toEqual(["dispatch"]);
      // The later add moved the delayed job to its own time.
      expect(delayed.map((job) => [job.name, job.opts.delay])).toEqual([["deliver", 1000]]);
    } finally {
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  test("a worker runs a woken dispatch and the delivery it queues", async () => {
    const prefix = `comp-test-worker-${workspaceId}`;
    const { queue, jobs } = createHubQueue(REDIS_URL, prefix);
    const applied = Promise.withResolvers<HubEvent>();

    const watcher: Listener = {
      id: "test-watcher",
      version: 1,
      events: ["policy.created"],
      emits: [],
      apply: (events) =>
        Effect.sync(() => {
          const [first] = events;

          if (first) applied.resolve(first);
        }),
    };

    const live = makeTestHub({
      store,
      listeners: [watcher],
      writers: () => ({}),
      jobs,
      runs: null,
    });

    // The worker runs each job through a runner, as `HubWorker` does.
    const worker = Effect.gen(function* () {
      const runner = yield* makeRunner();

      yield* startHubWorker({
        redisUrl: REDIS_URL,
        queue,
        concurrency: 4,
        runner,
        prefix,
        handlers: {
          provision: () => Effect.void,
          dispatch: () => Effect.promise(() => live.dispatch()),
          deliver: (key) => Effect.promise(() => live.deliver(key)),
          repair: () => Effect.promise(() => live.repair()),
          clock: () => Effect.promise(() => live.clock()),
          reconcile: (listener, workspace, daily) =>
            Effect.promise(() => live.reconcile(listener, workspace, daily)),
          daily: () => Effect.promise(() => live.daily()),
        },
      });

      const policyId = createId(ID_PREFIXES.policy);

      yield* Effect.promise(() =>
        live.recordNow([{ workspaceId, type: "policy.created", subjectId: policyId, payload: {} }]),
      );

      const event = yield* Effect.promise(() => applied.promise);

      expect(event).toMatchObject({ type: "policy.created", subjectId: policyId, depth: 0 });
    });

    try {
      // Closing the scope closes the worker.
      await Effect.runPromise(Effect.scoped(worker));
    } finally {
      await live.dispose();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  }, 15_000);
});
