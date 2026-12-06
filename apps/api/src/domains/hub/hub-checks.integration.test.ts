import { afterAll, describe, expect, test } from "bun:test";
import { createDb } from "@comp/core/db";
import type { EventType } from "@comp/core/events";
import { type HubListener, ListenerError } from "@comp/core/events/listener";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { createMemoryKv } from "@comp/core/kv";
import { CHECKS, checkDefinition, checkIdOf, checkPresetKey } from "@comp/workflows/checks";
import type { WorkflowDefinition } from "@comp/workflows/definition";
import type { WorkflowPreset } from "@comp/workflows/presets";
import { Effect, Layer } from "effect";
import { Pool } from "pg";
import type { DbTx } from "../../platform/txid.ts";
import { SYSTEM_PRESETS } from "../workflows/system-presets.ts";
import { pgWorkflowAdminStore } from "../workflows/workflow-admin-store-pg.ts";
import { ProvisionPresets, Provisioning } from "../workflows/workflow-provision.ts";
import { pgWorkflowStore } from "../workflows/workflow-store-pg.ts";
import { WorkflowStore, type WorkflowStoreService } from "../workflows/workflow-store.ts";
import { pgHubStore } from "./hub-store-pg.ts";
import type { DeliveryKey } from "./hub-store.ts";
import { LISTENER_SPECS } from "./listeners/index.ts";
import { holdOutbox, makeTestHub } from "./testing.ts";

/** Provisioning over a workflow store with these presets, each call on its own. */
function provisioningOver(
  store: WorkflowStoreService,
  presets: readonly WorkflowPreset[] = SYSTEM_PRESETS,
) {
  const layer = Provisioning.layer.pipe(
    Layer.provide([
      Layer.succeed(WorkflowStore, store),
      Layer.succeed(ProvisionPresets, { presets, retired: [] }),
    ]),
  );

  return {
    provisionWorkspace: (workspaceId: string) =>
      Effect.runPromise(
        Effect.gen(function* () {
          return yield* (yield* Provisioning).provisionWorkspace(workspaceId);
        }).pipe(Effect.provide(layer)),
      ),
  };
}

/**
 * Checks as system workflows on Postgres (ADR 0057): a delivery's run and built-in step move
 * with the delivery in the hub's transactions, a hand-off to the engine, a pause that holds the
 * check's deliveries in the status write's transaction, its resume, and the engine's store
 * reading only `driver = 'engine'` runs. Skips without the local database (`turbo dev`).
 */

const DATABASE_URL =
  process.env["HUB_TEST_DATABASE_URL"] ??
  process.env["WORKFLOW_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const ready = await pool.query(
      `SELECT EXISTS (SELECT 1 FROM information_schema.columns
                       WHERE table_name = 'workflow_run' AND column_name = 'driver') AS ready`,
    );

    if (!ready.rows[0]?.ready) throw new Error("no driver column");

    return pool;
  } catch {
    await pool.end().catch(() => undefined);

    return null;
  }
}

const infra = await connect();
const releaseOutbox = await holdOutbox(infra ? DATABASE_URL : null);

afterAll(releaseOutbox);

afterAll(async () => {
  await infra?.end();
});

const EVENTS: readonly EventType[] = ["control.updated"];

const preset: WorkflowPreset = {
  key: checkPresetKey("evidence"),
  version: 1,
  name: CHECKS.evidence.name,
  description: CHECKS.evidence.description,
  concurrency: 5,
  definition: checkDefinition("evidence", EVENTS),
};

/** The evidence check in miniature: it counts one proof per event, and fails for `failing`. */
const applied: string[] = [];
const failing = new Set<string>();

const listener: HubListener<DbTx, Record<never, never>, unknown> = {
  id: "evidence",
  version: 1,
  events: EVENTS,
  emits: [],
  apply: (events, _prepared, ctx) =>
    Effect.gen(function* () {
      for (const event of events) {
        if (failing.has(event.subjectId))
          return yield* new ListenerError({ code: "upstream", message: "Jev is down" });

        ctx.tally("proofs_added");
        applied.push(event.subjectId);
      }
    }),
};

const infraDb = infra ? createDb(infra) : null;

describe.skipIf(!infra)("checks on Postgres (ADR 0057)", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with it set.
  const pool = infra as Pool;
  // SAFETY: `infraDb` is set whenever `infra` is.
  const db = infraDb as ReturnType<typeof createDb>;
  const workspaceId = `ws_test_${crypto.randomUUID()}`;
  const ownerId = `user_test_${crypto.randomUUID()}`;
  const delivers: DeliveryKey[] = [];
  const reconciles: string[] = [];
  const runJobs: string[] = [];

  const workflows = pgWorkflowStore(pool, createMemoryKv(), () =>
    createId(ID_PREFIXES.workflow_event),
  );

  const admin = pgWorkflowAdminStore(pool);

  const hub = makeTestHub({
    store: pgHubStore(pool, db),
    listeners: [listener],
    writers: () => ({}),
    jobs: {
      deliver: (key) =>
        Effect.sync(() => {
          delivers.push(key);
        }),
      reconcile: (state, _daily, tag) =>
        Effect.sync(() => {
          reconciles.push(`${state.listener}:${tag}`);
        }),
      wake: () => Effect.void,
    },
    runs: {
      run: (runId) =>
        Effect.sync(() => {
          runJobs.push(runId);
        }),
    },
  });

  const provisioning = provisioningOver(workflows, [preset]);

  const key = (subjectKey: string): DeliveryKey => ({
    listener: "evidence",
    workspaceId,
    subjectKey,
  });

  const record = (subjectId: string) =>
    hub.recordNow([
      { workspaceId, type: "control.updated", subjectId, payload: { change: "status" } },
    ]);

  const checkId = async () =>
    (await Effect.runPromise(workflows.presetWorkflow(workspaceId, preset.key)))?.id ?? "";

  const runOf = async (subjectId: string) => {
    const { rows } = await pool.query<{
      id: string;
      status: string;
      driver: string;
      error: string | null;
      skipped_reason: string | null;
      acts_as: string | null;
    }>(
      `SELECT id, status, driver, error, skipped_reason, acts_as FROM workflow_run
        WHERE workspace_id = $1 AND subject_id = $2`,
      [workspaceId, subjectId],
    );

    expect(rows).toHaveLength(1);

    const [run] = rows;

    if (!run) throw new Error("no run");

    return run;
  };

  const stepOf = async (runId: string, nodeKey: string) =>
    (
      await pool.query<{ status: string; output: unknown; attempt: number }>(
        "SELECT status, output, attempt FROM workflow_step_run WHERE run_id = $1 AND node_key = $2",
        [runId, nodeKey],
      )
    ).rows[0];

  const deliveries = async () =>
    (
      await pool.query<{ status: string; run_id: string | null }>(
        "SELECT status, run_id FROM hub_delivery WHERE workspace_id = $1 ORDER BY created_at, id",
        [workspaceId],
      )
    ).rows;

  afterAll(async () => {
    await pool.query("DELETE FROM workflow_event WHERE workspace_id = $1", [workspaceId]);
    await pool.query("DELETE FROM workspace WHERE id = $1", [workspaceId]);
    await pool.query('DELETE FROM "user" WHERE id = $1', [ownerId]);
  });

  test("provisioning makes the check; a delivery runs once with one run and its summary", async () => {
    await pool.query(
      `INSERT INTO workspace (id, name, slug, website, "createdAt") VALUES ($1, 'Test', $1, 'https://test.example', now())`,
      [workspaceId],
    );
    await pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Owen', $1 || '@example.com', true, now(), now())`,
      [ownerId],
    );
    await pool.query(
      `INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'owner', now())`,
      [`mem_${crypto.randomUUID()}`, workspaceId, ownerId],
    );

    expect(await provisioning.provisionWorkspace(workspaceId)).toBe(1);
    expect(await provisioning.provisionWorkspace(workspaceId)).toBe(0);

    const control = createId(ID_PREFIXES.control);

    await record(control);

    const dispatched = await hub.dispatch();

    // The check's trigger row never starts an engine run: the hub makes the delivery's run.
    expect(dispatched.runs).toBe(0);
    expect(dispatched.checkRuns).toBeGreaterThanOrEqual(1);

    const queued = await runOf(control);

    expect(queued).toMatchObject({ status: "queued", driver: "hub" });
    expect(await deliveries()).toEqual([{ status: "pending", run_id: queued.id }]);

    expect(await hub.deliver(key(control))).toBe("done");
    expect(await hub.deliver(key(control))).toBe("idle");

    const run = await runOf(control);

    expect(applied.filter((id) => id === control)).toEqual([control]);
    expect(run).toMatchObject({ status: "succeeded", driver: "hub", error: null });
    expect(await stepOf(run.id, "check")).toEqual({
      status: "succeeded",
      attempt: 1,
      output: { summary: { batch: 1, written: { proofs_added: 1 }, emitted: 0 } },
    });
  });

  test("a failed delivery's run waits with the error, its built-in step until the retry", async () => {
    const subject = createId(ID_PREFIXES.control);

    failing.add(subject);

    await record(subject);
    await hub.dispatch();
    expect(await hub.deliver(key(subject))).toBe("failed");

    const run = await runOf(subject);

    expect(run).toMatchObject({ status: "waiting", driver: "hub", error: "upstream: Jev is down" });
    expect((await stepOf(run.id, "check"))?.status).toBe("waiting");

    // A redrive after it failed for good brings the run back too.
    await pool.query(
      "UPDATE hub_delivery SET status = 'running', leased_until = now() - interval '1 minute' WHERE run_id = $1",
      [run.id],
    );
    await pool.query("UPDATE workflow_run SET status = 'failed' WHERE id = $1", [run.id]);

    const store = pgHubStore(pool, db);

    expect(await Effect.runPromise(store.expireLeases(new Date()))).toBeGreaterThanOrEqual(1);
    await pool.query("UPDATE hub_delivery SET status = 'failed' WHERE run_id = $1", [run.id]);
    expect(
      await Effect.runPromise(store.redrive({ listener: "evidence", workspaceId }, new Date())),
    ).toBe(1);
    expect((await runOf(subject)).status).toBe("queued");
    expect((await stepOf(run.id, "check"))?.status).toBe("pending");
    await pool.query("UPDATE hub_delivery SET status = 'done' WHERE run_id = $1", [run.id]);
  });

  test("a version with an added step hands the run to the engine after the built-in step", async () => {
    const workflowId = await checkId();
    const versionId = createId(ID_PREFIXES.workflow_version);

    const definition: WorkflowDefinition = {
      ...preset.definition,
      nodes: [
        ...preset.definition.nodes,
        {
          key: "post",
          name: "Post to Slack",
          label: "#security",
          kind: "notify",
          inputs: [{ name: "summary", description: "" }],
          outputs: [],
          tools: [],
          code: "export default async () => ({})",
          agent: null,
          each: null,
        },
      ],
      edges: [...preset.definition.edges, { from: "check", to: "post" }],
    };

    await pool.query(
      `INSERT INTO workflow_version (id, workspace_id, workflow_id, revision, definition, source, published_by, note)
       VALUES ($1, $2, $3, 2, $4::jsonb, 'member', $5, 'Slack')`,
      [versionId, workspaceId, workflowId, JSON.stringify(definition), ownerId],
    );
    await pool.query("UPDATE workflow SET active_version_id = $2 WHERE id = $1", [
      workflowId,
      versionId,
    ]);

    const control = createId(ID_PREFIXES.control);

    await record(control);
    await hub.dispatch();
    await hub.deliver(key(control));

    const run = await runOf(control);

    expect(run).toMatchObject({ status: "queued", driver: "engine", acts_as: ownerId });
    expect((await stepOf(run.id, "check"))?.status).toBe("succeeded");
    expect((await stepOf(run.id, "post"))?.status).toBe("pending");
    expect(runJobs).toContain(run.id);

    // The engine claims it now that it drives it.
    expect((await Effect.runPromise(workflows.claimRun(run.id)))?.status).toBe("queued");
  });

  test("pause holds the check's deliveries in its status write; resume lets them run", async () => {
    const workflowId = await checkId();
    const pending = createId(ID_PREFIXES.control);

    // A row dispatched before the pause.
    await record(pending);
    await hub.dispatch();

    const paused = await Effect.runPromise(
      admin.updateWorkflow(
        workspaceId,
        workflowId,
        { status: "paused", deliveries: { listener: "evidence", hold: true } },
        ["active"],
      ),
    );

    expect(paused.changed).toBe(true);

    // A row dispatched while paused.
    const later = createId(ID_PREFIXES.control);

    await record(later);
    await hub.dispatch();

    const held = (await deliveries()).filter((row) => row.status === "paused");

    expect(held).toHaveLength(2);
    expect(await hub.deliver(key(pending))).toBe("idle");
    expect(await hub.deliver(key(later))).toBe("idle");
    expect(await hub.reconcile("evidence", workspaceId, false)).toBe(false);
    expect(applied).not.toContain(later);

    await Effect.runPromise(
      admin.updateWorkflow(
        workspaceId,
        workflowId,
        {
          status: "active",
          clearSuspension: true,
          deliveries: { listener: "evidence", hold: false },
        },
        ["paused"],
      ),
    );

    delivers.length = 0;

    expect(await hub.resumed(workspaceId, "evidence")).toBe(2);
    expect(delivers.map((entry) => entry.subjectKey).toSorted()).toEqual(
      [pending, later].toSorted(),
    );
    expect(reconciles.some((tag) => tag.startsWith("evidence:resume."))).toBe(true);

    expect(await hub.deliver(key(pending))).toBe("done");
    expect(await hub.deliver(key(later))).toBe("done");
    expect(applied).toContain(later);
    expect((await deliveries()).filter((row) => row.status === "paused")).toEqual([]);
  });

  /**
   * Runs `during` while a resume's transaction (what `updateWorkflow` writes) is open, and
   * commits the resume once `during` waits on it or has settled.
   */
  const raceResume = async <T>(workflowId: string, during: () => Promise<T>) => {
    const resume = await pool.connect();

    try {
      await resume.query("BEGIN");
      await resume.query(
        "UPDATE workflow SET status = 'active', updated_at = now() WHERE id = $1",
        [workflowId],
      );
      await resume.query(
        `UPDATE hub_delivery SET status = 'pending', next_attempt_at = now()
          WHERE workspace_id = $1 AND listener = 'evidence' AND status = 'paused'`,
        [workspaceId],
      );

      const pid = (await resume.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]
        ?.pid;

      const state = { settled: false };

      const result = during().finally(() => {
        state.settled = true;
      });

      for (let tries = 0; !state.settled && tries < 200; tries += 1) {
        // oxlint-disable-next-line no-await-in-loop -- waits for `during` to block on the resume.
        const blocked = await pool.query(
          "SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))",
          [pid],
        );

        if ((blocked.rowCount ?? 0) > 0) break;

        // oxlint-disable-next-line no-await-in-loop -- as above.
        await Bun.sleep(10);
      }

      await resume.query("COMMIT");

      return await result;
    } finally {
      resume.release();
    }
  };

  test("a dispatch that reads the check while a resume commits writes pending rows", async () => {
    const workflowId = await checkId();

    await Effect.runPromise(
      admin.updateWorkflow(
        workspaceId,
        workflowId,
        { status: "paused", deliveries: { listener: "evidence", hold: true } },
        ["active"],
      ),
    );

    const control = createId(ID_PREFIXES.control);

    await record(control);
    await raceResume(workflowId, () => hub.dispatch());

    const { rows } = await pool.query<{ status: string }>(
      "SELECT d.status FROM hub_delivery d JOIN workflow_event e ON e.id = d.event_id WHERE e.subject_id = $1",
      [control],
    );

    expect(rows.map((row) => row.status)).toEqual(["pending"]);
    expect(await hub.deliver(key(control))).toBe("done");
    expect(applied).toContain(control);
  });

  test("a claim that reads the check while a resume commits runs its rows", async () => {
    const workflowId = await checkId();
    const control = createId(ID_PREFIXES.control);

    await record(control);
    await hub.dispatch();
    // A pause that committed after the dispatch: the row is still pending.
    await pool.query("UPDATE workflow SET status = 'paused' WHERE id = $1", [workflowId]);

    expect(await raceResume(workflowId, () => hub.deliver(key(control)))).toBe("done");
    expect(applied).toContain(control);
  });

  test("repair moves paused rows of a check that is no longer paused back to pending", async () => {
    const control = createId(ID_PREFIXES.control);

    await record(control);
    await hub.dispatch();
    // A paused row the resume missed, under an active check.
    await pool.query(
      `UPDATE hub_delivery SET status = 'paused'
        WHERE event_id IN (SELECT id FROM workflow_event WHERE subject_id = $1)`,
      [control],
    );

    delivers.length = 0;

    expect((await hub.repair()).unpaused).toBeGreaterThanOrEqual(1);
    expect(delivers.map((entry) => entry.subjectKey)).toContain(control);
    expect(await hub.deliver(key(control))).toBe("done");
    expect(applied).toContain(control);
  });

  test("the engine's store reads only runs it drives", async () => {
    const workflowId = await checkId();
    const old = new Date(Date.now() - 3_600_000);

    const { rows } = await pool.query<{ version: string }>(
      "SELECT active_version_id AS version FROM workflow WHERE id = $1",
      [workflowId],
    );

    const versionId = rows[0]?.version ?? "";

    const ids = {
      waiting: createId(ID_PREFIXES.workflow_run),
      queued: createId(ID_PREFIXES.workflow_run),
    };

    for (const [status, runId] of Object.entries(ids)) {
      // oxlint-disable-next-line no-await-in-loop -- two rows.
      await pool.query(
        `INSERT INTO workflow_run (id, workspace_id, workflow_id, version_id, trigger_type, status,
                driver, created_at)
         VALUES ($1, $2, $3, $4, 'event', $5, 'hub', $6)`,
        [runId, workspaceId, workflowId, versionId, status, old],
      );
      // A built-in step that looks stalled, and one that looks like a lapsed agent lease.
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await pool.query(
        `INSERT INTO workflow_step_run (id, workspace_id, run_id, node_key, node_name, status,
                started_at, lease_until, eve_session_id)
         VALUES ($1, $2, $3, 'check', 'Check', $4, $5, $6, $7)`,
        [
          createId(ID_PREFIXES.workflow_step_run),
          workspaceId,
          runId,
          status === "waiting" ? "waiting" : "running",
          old,
          status === "waiting" ? old : null,
          status === "waiting" ? "ses_hub" : null,
        ],
      );
    }

    const now = new Date();
    const ours = new Set(Object.values(ids));

    const mine = <T>(list: readonly T[], idOf: (entry: T) => string) =>
      list.filter((entry) => ours.has(idOf(entry)));

    expect(await Effect.runPromise(workflows.claimRun(ids.queued))).toBeNull();
    expect(await Effect.runPromise(workflows.claimRun(ids.waiting))).toBeNull();
    expect(
      mine(
        await Effect.runPromise(workflows.liveRuns(["queued", "waiting"], now, 500)),
        (run) => run.id,
      ),
    ).toEqual([]);
    expect(mine(await Effect.runPromise(workflows.idleWaits(now, now)), (id) => id)).toEqual([]);
    expect(
      mine(await Effect.runPromise(workflows.stalledSteps(now)), (step) => step.runId),
    ).toEqual([]);
    expect(
      mine(await Effect.runPromise(workflows.expiredLeases(now)), (lease) => lease.runId),
    ).toEqual([]);

    // The same rows driven by the engine are its again.
    await pool.query("UPDATE workflow_run SET driver = 'engine' WHERE id = ANY($1::text[])", [
      [...ours],
    ]);

    expect(
      mine(
        await Effect.runPromise(workflows.liveRuns(["queued", "waiting"], now, 500)),
        (run) => run.id,
      ),
    ).toHaveLength(2);
    expect(
      mine(await Effect.runPromise(workflows.stalledSteps(now)), (step) => step.runId),
    ).toHaveLength(1);
    expect(
      mine(await Effect.runPromise(workflows.expiredLeases(now)), (lease) => lease.runId),
    ).toHaveLength(1);
    expect((await Effect.runPromise(workflows.claimRun(ids.queued)))?.status).toBe("queued");
  });
});

describe.skipIf(!infra)("every check in a fresh workspace (ADR 0057)", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with it set.
  const pool = infra as Pool;
  // SAFETY: `infraDb` is set whenever `infra` is.
  const db = infraDb as ReturnType<typeof createDb>;
  const workspaceId = `ws_test_${crypto.randomUUID()}`;
  const ownerId = `user_test_${crypto.randomUUID()}`;
  const delivers: DeliveryKey[] = [];

  const workflows = pgWorkflowStore(pool, createMemoryKv(), () =>
    createId(ID_PREFIXES.workflow_event),
  );

  // Every registered listener, applying nothing: this suite checks which runs an event makes.
  const listeners = LISTENER_SPECS.map(
    ({ id, version, events }): HubListener<DbTx, Record<never, never>, unknown> => ({
      id,
      version,
      events,
      emits: [],
      apply: () => Effect.void,
    }),
  );

  const hub = makeTestHub({
    store: pgHubStore(pool, db),
    listeners,
    writers: () => ({}),
    jobs: {
      deliver: (key) =>
        Effect.sync(() => {
          delivers.push(key);
        }),
      reconcile: () => Effect.void,
      wake: () => Effect.void,
    },
    runs: { run: () => Effect.void },
  });

  const provisioning = provisioningOver(workflows);

  /** Runs per check of the workspace, by preset key. */
  const runsByCheck = async () =>
    (
      await pool.query<{ preset_key: string; runs: number; succeeded: number }>(
        `SELECT w.preset_key, count(r.id)::int AS runs,
                count(r.id) FILTER (WHERE r.status = 'succeeded')::int AS succeeded
           FROM workflow w LEFT JOIN workflow_run r ON r.workflow_id = w.id
          WHERE w.workspace_id = $1
          GROUP BY w.preset_key ORDER BY w.preset_key`,
        [workspaceId],
      )
    ).rows;

  afterAll(async () => {
    await pool.query("DELETE FROM workflow_event WHERE workspace_id = $1", [workspaceId]);
    await pool.query("DELETE FROM workspace WHERE id = $1", [workspaceId]);
    await pool.query('DELETE FROM "user" WHERE id = $1', [ownerId]);
  });

  test("provisioning makes every system workflow once; an event runs each check that takes it, once", async () => {
    await pool.query(
      `INSERT INTO workspace (id, name, slug, website, "createdAt") VALUES ($1, 'Fresh', $1, 'https://fresh.example', now())`,
      [workspaceId],
    );
    await pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Owen', $1 || '@example.com', true, now(), now())`,
      [ownerId],
    );
    await pool.query(
      `INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'owner', now())`,
      [`mem_${crypto.randomUUID()}`, workspaceId, ownerId],
    );

    expect(await provisioning.provisionWorkspace(workspaceId)).toBe(SYSTEM_PRESETS.length);
    expect(await provisioning.provisionWorkspace(workspaceId)).toBe(0);

    const { rows: provisioned } = await pool.query<{
      preset_key: string;
      owner_kind: string;
      status: string;
      triggers: string[];
    }>(
      `SELECT w.preset_key, w.owner_kind, w.status,
              coalesce(array_agg(t.config->>'event' ORDER BY t.config->>'event')
                         FILTER (WHERE t.enabled AND t.type = 'event'), '{}') AS triggers
         FROM workflow w LEFT JOIN workflow_trigger t ON t.workflow_id = w.id
        WHERE w.workspace_id = $1
        GROUP BY w.id ORDER BY w.preset_key`,
      [workspaceId],
    );

    expect(provisioned).toEqual(
      SYSTEM_PRESETS.map((system) => ({
        preset_key: system.key,
        owner_kind: "system",
        status: "active",
        triggers: [
          ...(LISTENER_SPECS.find((spec) => spec.id === checkIdOf(system.key))?.events ?? []),
        ].toSorted(),
      })).toSorted((a, b) => a.preset_key.localeCompare(b.preset_key)),
    );

    // One event that four listeners take.
    const policy = createId(ID_PREFIXES.policy);

    await hub.recordNow([
      {
        workspaceId,
        type: "policy.published",
        subjectId: policy,
        payload: { versionId: createId(ID_PREFIXES.policy_version) },
      },
    ]);
    await hub.dispatch();
    await hub.dispatch();

    const mine = delivers.filter((key) => key.workspaceId === workspaceId);

    expect(await Promise.all(mine.map((key) => hub.deliver(key)))).toEqual(mine.map(() => "done"));

    expect(await Promise.all(mine.map((key) => hub.deliver(key)))).toEqual(mine.map(() => "idle"));

    const takers = new Set<string>(
      LISTENER_SPECS.filter((spec) => spec.events.includes("policy.published")).map(
        (spec) => spec.id,
      ),
    );

    expect(takers.size).toBeGreaterThan(1);
    expect(await runsByCheck()).toEqual(
      SYSTEM_PRESETS.map((system) => {
        const n = takers.has(checkIdOf(system.key) ?? "") ? 1 : 0;

        return { preset_key: system.key, runs: n, succeeded: n };
      }).toSorted((a, b) => a.preset_key.localeCompare(b.preset_key)),
    );
  });
});
