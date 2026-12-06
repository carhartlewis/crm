import { afterAll, describe, expect, test } from "bun:test";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { createMemoryKv } from "@comp/core/kv";
import { RedisClient } from "bun";
import { Effect, Layer, ManagedRuntime } from "effect";
import { Pool } from "pg";
import type { JsonObject } from "@comp/workflows/json";
import { RETIRED_PRESETS, retiredPresetByKey, updatePlan } from "@comp/workflows/presets";
import { createDb } from "@comp/core/db";
import { Kv } from "../../../platform/kv.ts";
import { createHubQueue } from "../../hub/hub-bullmq.ts";
import { pgHubStore } from "../../hub/hub-store-pg.ts";
import { holdOutbox, makeTestHub } from "../../hub/testing.ts";
import { pgWorkflowAdminStore } from "../workflow-admin-store-pg.ts";
import { derivedDraft } from "../workflow-draft-columns-pg.ts";
import { Provisioning, ProvisionPresets } from "../workflow-provision.ts";
import { definitionJson, type RunPruneBatch, WorkflowStore } from "../workflow-store.ts";
import { pgWorkflowStore } from "../workflow-store-pg.ts";
import { BrowserCapture } from "./browser-capture.ts";
import { EngineCore } from "./engine.ts";
import { EngineJobs, EngineSettings, StepAccess } from "./ports.ts";
import { AgentSessions } from "./sessions.ts";
import { WorkflowSlots } from "./slots.ts";
import { redisSlots } from "./slots-adapter.ts";
import { type StepReply, StepRunner } from "./step-client.ts";
import type { SettleInput, StartRunInput } from "./types.ts";

/**
 * The engine against real Postgres and Redis (spec 11, engine). It runs only when the local
 * infrastructure is up and the database has the workflow tables; otherwise it skips. It never
 * touches the app database by default: point WORKFLOW_TEST_DATABASE_URL at a local database with
 * this branch's migrations (`DATABASE_URL=… bun run db:migrate` in packages/core).
 */

const DATABASE_URL =
  process.env["WORKFLOW_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/comp_workflows_engine_test";

const REDIS_URL = process.env["WORKFLOW_TEST_REDIS_URL"] ?? "redis://localhost:56379/1";

async function connect() {
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 1000 });

  try {
    const tables = await pool.query(
      "SELECT to_regclass('public.workflow_run') IS NOT NULL AS ready",
    );

    if (!tables.rows[0]?.ready) throw new Error("no workflow tables");

    const redis = new RedisClient(REDIS_URL, { connectionTimeout: 1000, autoReconnect: false });

    await redis.send("PING", []);

    return { pool, redis };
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
  infra?.redis.close();
  await infra?.pool.end();
});

describe.skipIf(!infra)("the engine on Postgres and Redis", () => {
  // SAFETY: the suite is skipped when `infra` is null, so its tests only run with both set.
  const pool = infra?.pool as Pool;
  // SAFETY: as above.
  const redis = infra?.redis as RedisClient;
  const workspaceId = `ws_test_${crypto.randomUUID()}`;
  const userId = `user_test_${crypto.randomUUID()}`;
  const companyId = createId(ID_PREFIXES.company);
  const queued: { runId: string; at: number | undefined }[] = [];

  test("workspace creation queues one provisioning job across repeated requests", async () => {
    const { queue, jobs } = createHubQueue(REDIS_URL, `comp-test-${workspaceId}`);

    try {
      await Effect.runPromise(jobs.provision(workspaceId));
      await Effect.runPromise(jobs.provision(workspaceId));
      const waiting = await queue.getWaiting();

      expect(waiting.map((job) => job.data)).toEqual([{ kind: "provision", workspaceId }]);
    } finally {
      await queue.obliterate();
      await queue.close();
    }
  });

  let sessionResult: JsonObject = { outcome: "complete", summary: "Found it." };

  const recordIds = Array.from({ length: 25 }, (_, index) => `com_${index}`);

  const kv = createMemoryKv();
  const store = pgWorkflowStore(pool, kv, () => createId(ID_PREFIXES.workflow_event));

  const ports = Layer.mergeAll(
    Layer.succeed(WorkflowStore, store),
    Layer.succeed(WorkflowSlots, redisSlots(redis, `comp-test-${workspaceId}`)),
    Layer.succeed(Kv, kv),
    Layer.succeed(EngineJobs, {
      run: (runId, at) =>
        Effect.sync(() => {
          queued.push({ runId, at });
        }),
      wake: () => Effect.void,
      provision: null,
    }),
    Layer.succeed(StepRunner, {
      run: (request) =>
        Effect.succeed<StepReply>({
          kind: "ran",
          envelope: {
            kind: "ok",
            output:
              request.nodeKey === "load"
                ? { company_id: companyId, name: "Acme", domain: "acme.test" }
                : request.nodeKey === "plan"
                  ? {
                      field: { id: "fld_1", key: "stage", label: "Stage", entity: "company" },
                      record_ids: recordIds,
                      record_count: recordIds.length,
                      refill: false,
                    }
                  : { company_id: companyId, outcome: "complete", summary: "Found it." },
            wouldDo: [],
            emits:
              request.nodeKey === "announce"
                ? [{ type: "company.researched", subjectId: companyId }]
                : [],
            log: "",
          },
          log: "",
        }),
    }),
    Layer.succeed(AgentSessions, {
      start: () => Effect.sync(() => `wrun_${crypto.randomUUID()}`),
      read: () =>
        Effect.sync(() => ({ turn: "settled", outcome: "completed", result: sessionResult })),
      end: () => Effect.void,
    }),
    Layer.succeed(StepAccess, {
      apiUrl: "http://api.test",
      readOnlyTool: (tool) => tool.startsWith("get_"),
      mintToken: () => Effect.succeed("token"),
    }),
    Layer.succeed(BrowserCapture, {
      capture: () => Effect.succeed({ kind: "failed", error: "No browser in this test." }),
    }),
    Layer.succeed(EngineSettings, {
      retryWaitsMs: [1, 1],
      settleReadWaitsMs: [1, 1, 1],
      pruneWindow: 2000,
      newId: (kind) => createId(ID_PREFIXES[kind]),
    }),
    // Provisioning is the hub's (ADR 0057); the retired presets stand in as presets, so it has
    // some to make.
    Layer.succeed(ProvisionPresets, { presets: RETIRED_PRESETS, retired: [] }),
  );

  const runtime = ManagedRuntime.make(
    Layer.mergeAll(EngineCore.layer, Provisioning.layer).pipe(Layer.provide(ports)),
  );

  afterAll(() => runtime.dispose());

  /** Runs a store call or an engine call. */
  const perform = <A, E>(effect: Effect.Effect<A, E, EngineCore | Provisioning>) =>
    runtime.runPromise(effect);

  const engine = {
    scheduleTick: () =>
      perform(Effect.flatMap(Effect.service(EngineCore), (core) => core.scheduleTick())),
    startRun: (input: StartRunInput) =>
      perform(Effect.flatMap(Effect.service(EngineCore), (core) => core.startRun(input))),
    cancelRun: (runId: string, workspace?: string) =>
      perform(
        Effect.flatMap(Effect.service(EngineCore), (core) => core.cancelRun(runId, workspace)),
      ),
    advance: (runId: string) =>
      perform(Effect.flatMap(Effect.service(EngineCore), (core) => core.advance(runId))),
    settle: (workspace: string, input: SettleInput) =>
      perform(Effect.flatMap(Effect.service(EngineCore), (core) => core.settle(workspace, input))),
  };

  const provisioning = {
    provisionWorkspace: (id: string) =>
      perform(
        Effect.flatMap(Effect.service(Provisioning), (service) => service.provisionWorkspace(id)),
      ),
  };

  // The hub plans event runs (ADR 0054); the engine runs them.
  const hub = makeTestHub({
    store: pgHubStore(pool, createDb(pool), () => createId(ID_PREFIXES.hub_delivery)),
    listeners: [],
    writers: () => ({}),
    jobs: { deliver: () => Effect.void, reconcile: () => Effect.void, wake: () => Effect.void },
    runs: {
      run: (runId) =>
        Effect.sync(() => {
          queued.push({ runId, at: undefined });
        }),
    },
    now: Date.now,
  });

  const drain = async () => {
    for (let index = 0; index < 20; index += 1) {
      const job = queued.shift();

      if (!job) return;

      // oxlint-disable-next-line no-await-in-loop -- one job after another, as one worker.
      await engine.advance(job.runId);
    }
  };

  afterAll(async () => {
    // Only the rows this test wrote; the workspace cascades to every workflow table.
    await pool.query("DELETE FROM workspace WHERE id = $1", [workspaceId]);
    await pool.query('DELETE FROM "user" WHERE id = $1', [userId]);
  });

  test("provisions presets, dispatches once, runs research and mirrors the status", async () => {
    await pool.query(
      `INSERT INTO workspace (id, name, slug, website, "createdAt") VALUES ($1, 'Test', $1, 'https://test.example', now())`,
      [workspaceId],
    );
    await pool.query(
      `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
       VALUES ($1, 'Tess', $1 || '@example.com', true, now(), now())`,
      [userId],
    );
    await pool.query(
      `INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES ($1, $2, $3, 'owner', now())`,
      [`mem_${crypto.randomUUID()}`, workspaceId, userId],
    );
    await pool.query("INSERT INTO company (id, workspace_id, name) VALUES ($1, $2, 'Acme')", [
      companyId,
      workspaceId,
    ]);

    expect(await provisioning.provisionWorkspace(workspaceId)).toBe(RETIRED_PRESETS.length);
    expect(await provisioning.provisionWorkspace(workspaceId)).toBe(0);

    await perform(
      store.recordEvents([
        { workspaceId, type: "company.created", subjectId: companyId, actorUserId: userId },
      ]),
    );

    // Two dispatchers at once: one run.
    await Promise.all([hub.dispatch(), hub.dispatch()]);

    const runs = await pool.query("SELECT id, acts_as FROM workflow_run WHERE workspace_id = $1", [
      workspaceId,
    ]);

    expect(runs.rowCount).toBe(1);

    await drain();

    const runId = String(runs.rows[0]?.id);

    const research = (await perform(store.steps(runId))).find(
      (step) => step.nodeKey === "research",
    );

    expect((await perform(store.run(runId)))?.status).toBe("waiting");
    expect(research?.status).toBe("waiting");

    const status = async () =>
      (await pool.query("SELECT enrichment_status FROM company WHERE id = $1", [companyId])).rows[0]
        ?.enrichment_status;

    expect(await status()).toBe("running");

    const enrichedAt = async () =>
      (await pool.query("SELECT enriched_at FROM company WHERE id = $1", [companyId])).rows[0]
        ?.enriched_at;

    expect(await enrichedAt()).toBeNull();

    expect(
      await engine.settle(workspaceId, {
        runId,
        nodeKey: "research",
        itemIndex: null,
        sessionId: research?.eveSessionId ?? "",
        outcome: "completed",
      }),
    ).toEqual({ ok: true, settled: true });

    await drain();

    expect((await perform(store.run(runId)))?.status).toBe("succeeded");
    expect(await status()).toBe("complete");
    // The research presets skip a company researched in the last 30 days.
    expect(await enrichedAt()).toBeInstanceOf(Date);

    const emitted = await pool.query(
      "SELECT type FROM workflow_event WHERE workspace_id = $1 AND processed_at IS NULL",
      [workspaceId],
    );

    expect(emitted.rows.map((row) => row.type)).toEqual(["company.researched"]);
  });

  test("a live dedupe key returns the run already going", async () => {
    const workflow = await perform(store.presetWorkflow(workspaceId, "research-company"));

    if (!workflow) throw new Error("preset missing");

    const start = () =>
      engine.startRun({
        workspaceId,
        workflowId: workflow.id,
        kind: "manual",
        input: { company_id: companyId },
        startedBy: userId,
      });

    const first = await start();
    const second = await start();

    expect(first).toMatchObject({ ok: true, existing: false });
    expect(second).toEqual({ ok: true, runId: first.ok ? first.runId : "", existing: true });
  });

  test("an each step plans its items once, runs them in slots and aggregates them", async () => {
    sessionResult = { filled: 8, unanswered: 2, not_found: [] };

    const started = await engine.startRun({
      workspaceId,
      workflowId: (await perform(store.presetWorkflow(workspaceId, "fill-field")))?.id ?? "",
      kind: "manual",
      input: { field_id: "fld_1" },
      startedBy: userId,
    });

    if (!started.ok) throw new Error(started.message);

    await drain();

    const items = await perform(store.items(started.runId, "fill"));

    expect(
      items.map((item) => [
        item.index,
        Array.isArray(item.items) ? item.items.length : 0,
        item.status,
      ]),
    ).toEqual([
      [0, 10, "waiting"],
      [1, 10, "waiting"],
      [2, 5, "waiting"],
    ]);

    for (const item of items) {
      // oxlint-disable-next-line no-await-in-loop -- each item settles in turn.
      await engine.settle(workspaceId, {
        runId: started.runId,
        nodeKey: "fill",
        itemIndex: item.index,
        sessionId: item.eveSessionId ?? "",
        outcome: "completed",
      });
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await drain();
    }

    expect((await perform(store.run(started.runId)))?.status).toBe("succeeded");
    expect(
      (await perform(store.steps(started.runId))).find((step) => step.nodeKey === "fill")?.output,
    ).toEqual({
      results: [sessionResult, sessionResult, sessionResult],
      succeeded: 3,
      failed: 0,
      total: 3,
    });
  });

  test("cancel ends the run and its pending items in one write, and returns its txid", async () => {
    sessionResult = { filled: 1, unanswered: 0, not_found: [] };

    const started = await engine.startRun({
      workspaceId,
      workflowId: (await perform(store.presetWorkflow(workspaceId, "fill-field")))?.id ?? "",
      kind: "manual",
      input: { field_id: "fld_cancel" },
      startedBy: userId,
    });

    if (!started.ok) throw new Error(started.message);

    await drain();

    const canceled = await engine.cancelRun(started.runId, workspaceId);

    expect(canceled.canceled).toBe(true);
    expect(Number.isSafeInteger(canceled.txid)).toBe(true);

    const run = await pool.query(
      "SELECT status, xmin::text AS xmin FROM workflow_run WHERE id = $1",
      [started.runId],
    );

    expect(run.rows[0]?.status).toBe("canceled");
    // The txid is the transaction that wrote the row, the one the browser awaits on the shape.
    expect(Number(run.rows[0]?.xmin)).toBe(Number(canceled.txid) % 2 ** 32);
    expect(await engine.cancelRun(started.runId, workspaceId)).toEqual({
      canceled: false,
      txid: null,
    });
  });

  test("a due schedule trigger starts one run per slot and moves on", async () => {
    const workflow = await perform(store.presetWorkflow(workspaceId, "research-deal"));

    if (!workflow) throw new Error("preset missing");

    const due = new Date(Date.now() - 60_000);

    await pool.query(
      `INSERT INTO workflow_trigger (id, workspace_id, workflow_id, type, config, enabled, next_run_at)
       VALUES ($1, $2, $3, 'schedule', '{"every":"hour","timezone":"UTC"}'::jsonb, true, $4)`,
      [createId(ID_PREFIXES.workflow_trigger), workspaceId, workflow.id, due],
    );

    expect(await engine.scheduleTick()).toBe(1);
    expect(await engine.scheduleTick()).toBe(0);

    const next = await pool.query(
      "SELECT next_run_at FROM workflow_trigger WHERE workflow_id = $1 AND type = 'schedule'",
      [workflow.id],
    );

    expect(new Date(next.rows[0]?.next_run_at).getTime()).toBeGreaterThan(Date.now());
  });

  test("the reaper's queries find stalled code items and waiting runs nothing will wake", async () => {
    const [run] = (
      await pool.query<{ id: string }>(
        // No dedupe key: another live run may hold this run's key, and the test makes it live.
        "SELECT id FROM workflow_run WHERE workspace_id = $1 AND dedupe_key IS NULL ORDER BY created_at LIMIT 1",
        [workspaceId],
      )
    ).rows;

    if (!run) throw new Error("no run");

    const later = new Date(Date.now() + 86_400_000);

    // Make the run look old and waiting, with one item stuck in `running`.
    await pool.query(
      "UPDATE workflow_run SET status = 'waiting', created_at = now() - interval '1 hour' WHERE id = $1",
      [run.id],
    );
    await pool.query(
      `INSERT INTO workflow_step_item (id, workspace_id, run_id, node_key, "index", items, status, started_at)
       VALUES ($1, $2, $3, 'stuck', 0, '[]'::jsonb, 'running', now() - interval '1 hour')`,
      [createId(ID_PREFIXES.workflow_step_item), workspaceId, run.id],
    );

    const stalled = await perform(store.stalledSteps(new Date()));

    expect(stalled).toContainEqual({ runId: run.id, nodeKey: "stuck", itemIndex: 0 });
    expect(await perform(store.idleWaits(new Date(), new Date()))).toContain(run.id);

    // A lease that ends later means the run waits on purpose.
    await pool.query(
      `UPDATE workflow_step_item SET status = 'waiting', lease_until = $2
        WHERE run_id = $1 AND node_key = 'stuck'`,
      [run.id, later],
    );
    expect(await perform(store.idleWaits(new Date(), new Date()))).not.toContain(run.id);

    await pool.query("DELETE FROM workflow_step_item WHERE run_id = $1 AND node_key = 'stuck'", [
      run.id,
    ]);
    await pool.query("UPDATE workflow_run SET status = 'succeeded' WHERE id = $1", [run.id]);
  });

  test("the open-record queries page in creation order and leave records with a live run", async () => {
    const research = await perform(store.presetWorkflow(workspaceId, "research-company"));

    if (!research) throw new Error("preset missing");

    const ids = [0, 1, 2].map(() => createId(ID_PREFIXES.company));

    for (const [index, id] of ids.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- in creation order.
      await pool.query(
        `INSERT INTO company (id, workspace_id, name, created_at)
         VALUES ($1, $2, 'Open', now() - interval '1 hour' + $3 * interval '1 second')`,
        [id, workspaceId, index],
      );
    }

    const mine = (records: readonly { id: string }[]) =>
      records.flatMap((record) => (ids.includes(record.id) ? [record.id] : []));

    const first = await perform(store.pendingRecords(1000));

    expect(mine(first)).toEqual(ids);

    const firstOpen = first.find((record) => record.id === ids[0]);

    if (!firstOpen) throw new Error("no record");

    expect(mine(await perform(store.pendingRecords(1000, firstOpen)))).toEqual(ids.slice(1));

    // A live research run about a record takes it out of the open lists.
    const started = await engine.startRun({
      workspaceId,
      workflowId: research.id,
      kind: "manual",
      input: { company_id: ids[1] ?? "" },
      startedBy: userId,
    });

    expect(started.ok).toBe(true);
    expect(await perform(store.hasLiveRun(workspaceId, research.id, "company", ids[1] ?? ""))).toBe(
      true,
    );
    const others = ids.filter((_, index) => index !== 1);

    expect(mine(await perform(store.pendingRecords(1000)))).toEqual(others);
    expect(mine(await perform(store.staleRecords(new Date(), 1000)))).toEqual(others);
    expect(mine(await perform(store.unresearchedRecords(workspaceId, "company", 1000)))).toEqual(
      others,
    );

    if (started.ok) await engine.cancelRun(started.runId, workspaceId);

    // The canceled run is the record's last research run, and its final mirror was lost.
    await pool.query("UPDATE company SET enrichment_status = 'running' WHERE id = $1", [ids[1]]);
    const stale = await perform(store.staleRecords(new Date(), 1000));

    expect(stale.find((record) => record.id === ids[1])?.lastRun).toMatchObject({
      status: "canceled",
    });

    await pool.query("DELETE FROM company WHERE id = ANY($1::text[])", [ids]);
  });

  test("slots on Redis keep each workflow's limit and renew a held slot", async () => {
    const slots = redisSlots(redis, `comp-test-${workspaceId}`);
    const at = Date.now();

    expect(await perform(slots.acquire(workspaceId, "wfk_x", "a", at, at + 60_000, 1))).toBe(true);
    expect(await perform(slots.acquire(workspaceId, "wfk_x", "b", at, at + 60_000, 1))).toBe(false);
    expect(await perform(slots.acquire(workspaceId, "wfk_x", "a", at, at + 120_000, 1))).toBe(true);
    // A lapsed lease frees its slot.
    expect(
      await perform(slots.acquire(workspaceId, "wfk_x", "b", at + 130_000, at + 200_000, 1)),
    ).toBe(true);
    await perform(slots.release(workspaceId, "wfk_x", "b"));
    expect(await perform(slots.acquire(workspaceId, "wfk_x", "c", at, at + 60_000, 1))).toBe(true);
    await perform(slots.release(workspaceId, "wfk_x", "c"));
  });

  test("provisioning and preset updates write the synced draft columns (ADR 0042)", async () => {
    const preset = retiredPresetByKey("research-contact");
    const workflow = await perform(store.presetWorkflow(workspaceId, "research-contact"));

    if (!preset || !workflow) throw new Error("preset missing");

    const synced = async () =>
      (
        await pool.query<{
          draft_graph: unknown;
          draft_differs: boolean;
          draft_revision: number;
        }>("SELECT draft_graph, draft_differs, draft_revision FROM workflow WHERE id = $1", [
          workflow.id,
        ])
      ).rows[0];

    expect(await synced()).toEqual({
      draft_graph: derivedDraft(definitionJson(preset.definition)).graph,
      draft_differs: false,
      draft_revision: 1,
    });

    const renamed = (suffix: string) => ({
      ...preset,
      version: (workflow.presetVersion ?? 0) + 1,
      definition: {
        ...preset.definition,
        nodes: preset.definition.nodes.map((node, index) =>
          index === 0
            ? Object.assign(structuredClone(node), { name: `${node.name} ${suffix}` })
            : node,
        ),
      },
    });

    const apply = async (next: ReturnType<typeof renamed>) => {
      const current = await perform(store.presetWorkflow(workspaceId, "research-contact"));

      if (!current) throw new Error("preset missing");

      const plan = updatePlan(
        current,
        next,
        await perform(store.latestRevision(current.id)),
        await perform(store.triggers(current.id)),
        {
          newId: (kind) =>
            createId(
              ID_PREFIXES[kind === "workflowTrigger" ? "workflow_trigger" : "workflow_version"],
            ),
          now: new Date(),
        },
      );

      if (!plan) throw new Error("no update plan");

      return perform(store.applyPresetUpdate(current.id, current.presetVersion, plan));
    };

    // An unchanged draft takes the new preset version with it.
    const v2 = renamed("v2");

    expect(await apply(v2)).toBe(true);
    expect(await synced()).toEqual({
      draft_graph: derivedDraft(definitionJson(v2.definition)).graph,
      draft_differs: false,
      draft_revision: 2,
    });

    // A draft with unpublished edits is kept, and differs from the new active version.
    const edited = await perform(
      pgWorkflowAdminStore(pool).editDraft(
        workspaceId,
        workflow.id,
        { id: createId(ID_PREFIXES.workflow_draft_checkpoint), createdBy: userId },
        5,
        () => ({ ok: true, draft: definitionJson(renamed("edited").definition), label: "Edit" }),
      ),
    );

    expect(edited?.ok).toBe(true);

    const v3 = { ...renamed("v3"), version: v2.version + 1 };

    expect(await apply(v3)).toBe(true);
    expect(await synced()).toEqual({
      draft_graph: derivedDraft(definitionJson(renamed("edited").definition)).graph,
      draft_differs: true,
      draft_revision: 3,
    });
  });

  test("one dispatch page inserts its runs and their steps together, with the same conflict rules", async () => {
    const research = await perform(store.presetWorkflow(workspaceId, "research-company"));

    if (!research) throw new Error("preset missing");

    const [first, second] = [0, 1].map(() => createId(ID_PREFIXES.company));

    if (!first || !second) throw new Error("ids");

    // The second event about `first` clashes with the first one's live dedupe key in the same
    // insert, and is skipped as if it came after it.
    await perform(
      store.recordEvents(
        [first, first, second].map((subjectId) => ({
          workspaceId,
          type: "company.created",
          subjectId,
          actorUserId: userId,
        })),
      ),
    );

    await hub.dispatch();

    const runs = await pool.query<{ id: string; subject_id: string; steps: number }>(
      `SELECT r.id, r.subject_id, (SELECT count(*)::int FROM workflow_step_run s WHERE s.run_id = r.id) AS steps
         FROM workflow_run r WHERE r.workflow_id = $1 AND r.subject_id = ANY($2::text[])
        ORDER BY r.subject_id`,
      [research.id, [first, second]],
    );

    const nodes = retiredPresetByKey("research-company")?.definition.nodes.length ?? 0;

    expect(runs.rows.map((row) => [row.subject_id, row.steps])).toEqual(
      [first, second].toSorted().map((id) => [id, nodes]),
    );

    const pending = await pool.query(
      "SELECT 1 FROM workflow_event WHERE workspace_id = $1 AND type = 'company.created' AND processed_at IS NULL",
      [workspaceId],
    );

    expect(pending.rowCount).toBe(0);

    await pool.query("UPDATE workflow_run SET status = 'canceled' WHERE id = ANY($1::text[])", [
      runs.rows.map((row) => row.id),
    ]);
  });

  test("one schedule tick starts every due trigger's run and moves each trigger", async () => {
    const workflow = await perform(store.presetWorkflow(workspaceId, "research-deal"));

    if (!workflow) throw new Error("preset missing");

    const triggers = [0, 1].map(() => createId(ID_PREFIXES.workflow_trigger));

    for (const id of triggers) {
      // oxlint-disable-next-line no-await-in-loop -- one trigger after another.
      await pool.query(
        `INSERT INTO workflow_trigger (id, workspace_id, workflow_id, type, config, enabled, next_run_at)
         VALUES ($1, $2, $3, 'schedule', '{"every":"hour","timezone":"UTC"}'::jsonb, true, now() - interval '1 minute')`,
        [id, workspaceId, workflow.id],
      );
    }

    expect(await engine.scheduleTick()).toBe(2);
    expect(await engine.scheduleTick()).toBe(0);

    const moved = await pool.query<{ next_run_at: Date; runs: number }>(
      `SELECT t.next_run_at, (SELECT count(*)::int FROM workflow_run r WHERE r.trigger_id = t.id) AS runs
         FROM workflow_trigger t WHERE t.id = ANY($1::text[])`,
      [triggers],
    );

    expect(moved.rows.map((row) => row.runs)).toEqual([1, 1]);
    expect(moved.rows.every((row) => row.next_run_at.getTime() > Date.now())).toBe(true);

    await pool.query("DELETE FROM workflow_trigger WHERE id = ANY($1::text[])", [triggers]);
  });

  /** A workflow of its own, with versions and runs written as the test needs them. */
  async function retentionWorkflow() {
    const workflowId = createId(ID_PREFIXES.workflow);

    await pool.query(
      "INSERT INTO workflow (id, workspace_id, name, status) VALUES ($1, $2, 'Retention', 'active')",
      [workflowId, workspaceId],
    );

    let revision = 0;

    const version = async (source: string, ageDays: number) => {
      const id = createId(ID_PREFIXES.workflow_version);

      revision += 1;
      await pool.query(
        `INSERT INTO workflow_version (id, workspace_id, workflow_id, revision, definition, source, created_at)
         VALUES ($1, $2, $3, $4, '{}'::jsonb, $5, now() - $6 * interval '1 day')`,
        [id, workspaceId, workflowId, revision, source, ageDays],
      );

      return id;
    };

    const run = async (
      versionId: string,
      fields: {
        status: string;
        createdDays: number;
        finishedDays: number | null;
        subject?: string;
        preview?: boolean;
      },
    ) => {
      const id = createId(ID_PREFIXES.workflow_run);

      await pool.query(
        `INSERT INTO workflow_run (id, workspace_id, workflow_id, version_id, trigger_type, status,
                subject_kind, subject_id, created_at, finished_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now() - $9 * interval '1 day',
                 now() - $10 * interval '1 day')`,
        [
          id,
          workspaceId,
          workflowId,
          versionId,
          fields.preview ? "preview" : "manual",
          fields.status,
          fields.subject ? "company" : null,
          fields.subject ?? null,
          fields.createdDays,
          fields.finishedDays,
        ],
      );

      await pool.query(
        `INSERT INTO workflow_step_run (id, workspace_id, run_id, node_key, node_name)
         VALUES ($1, $2, $3, 'load', 'Load')`,
        [createId(ID_PREFIXES.workflow_step_run), workspaceId, id],
      );

      return id;
    };

    const left = async (ids: readonly string[]) =>
      (
        await pool.query<{ id: string }>("SELECT id FROM workflow_run WHERE id = ANY($1::text[])", [
          ids,
        ])
      ).rows
        .map((row) => row.id)
        .toSorted();

    return { workflowId, version, run, left };
  }

  test("pruning deletes old finished runs, keeps live ones and each record's latest run", async () => {
    const { version, run, left } = await retentionWorkflow();
    const active = await version("member", 60);
    const subject = createId(ID_PREFIXES.company);
    const other = createId(ID_PREFIXES.company);

    const doomed = [
      await run(active, { status: "succeeded", createdDays: 40, finishedDays: 40, subject }),
      await run(active, { status: "failed", createdDays: 40, finishedDays: 40 }),
      await run(active, { status: "canceled", createdDays: 45, finishedDays: 45 }),
      // Older than the live run about `other`.
      await run(active, { status: "succeeded", createdDays: 50, finishedDays: 50, subject: other }),
      // A preview is never a record's latest run.
      await run(active, {
        status: "succeeded",
        createdDays: 34,
        finishedDays: 34,
        subject,
        preview: true,
      }),
    ];

    const kept = [
      await run(active, { status: "succeeded", createdDays: 35, finishedDays: 35, subject }),
      await run(active, { status: "waiting", createdDays: 40, finishedDays: null, subject: other }),
      await run(active, { status: "succeeded", createdDays: 5, finishedDays: 5 }),
    ];

    const before = new Date(Date.now() - 30 * 86_400_000);
    let pruned = 0;

    let cursor: string | null = null;
    let batches = 0;

    // Windows of two, each going on from the last, until one reaches the cutoff.
    do {
      // oxlint-disable-next-line no-await-in-loop -- each window goes on after the last one.
      const batch: RunPruneBatch = await perform(store.pruneRuns(before, cursor, 2, 2));

      expect(batch.scanned).toBeLessThanOrEqual(2);
      pruned += batch.deleted;
      cursor = batch.cursor;
      batches += 1;
    } while (cursor !== null && batches < 1000);

    expect(cursor).toBeNull();
    // Six expired runs in windows of two: the kept one takes a window like the rest.
    expect(batches).toBeGreaterThanOrEqual(3);

    expect(pruned).toBeGreaterThanOrEqual(doomed.length);
    expect(await left([...doomed, ...kept])).toEqual(kept.toSorted());

    const steps = await pool.query(
      "SELECT 1 FROM workflow_step_run WHERE run_id = ANY($1::text[])",
      [doomed],
    );

    expect(steps.rowCount).toBe(0);
  });

  test("pruning deletes old preview versions with their runs, unless active or still running", async () => {
    const { workflowId, version, run, left } = await retentionWorkflow();
    const active = await version("preview", 10);
    const old = await version("preview", 10);
    const running = await version("preview", 10);
    const recent = await version("preview", 2);
    const published = await version("member", 10);

    await pool.query("UPDATE workflow SET active_version_id = $2 WHERE id = $1", [
      workflowId,
      active,
    ]);

    const oldRun = await run(old, {
      status: "succeeded",
      createdDays: 10,
      finishedDays: 10,
      preview: true,
    });

    const liveRun = await run(running, {
      status: "running",
      createdDays: 10,
      finishedDays: null,
      preview: true,
    });

    expect(
      await perform(store.prunePreviewVersions(new Date(Date.now() - 7 * 86_400_000), 1000)),
    ).toBe(1);

    const versions = await pool.query<{ id: string }>(
      "SELECT id FROM workflow_version WHERE workflow_id = $1",
      [workflowId],
    );

    expect(versions.rows.map((row) => row.id).toSorted()).toEqual(
      [active, running, recent, published].toSorted(),
    );
    expect(await left([oldRun, liveRun])).toEqual([liveRun]);
  });
});
