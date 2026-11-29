import { afterAll, describe, expect, test } from "bun:test";
import { createId, ID_PREFIXES } from "@crm/core/ids";
import { createMemoryKv } from "@crm/core/kv";
import { RedisClient } from "bun";
import { Pool } from "pg";
import { type EngineIdKind, makeWorkflowEngine } from "./workflow-engine.ts";
import { createWorkflowQueue } from "./workflow-bullmq.ts";
import { createRedisSlots } from "./workflow-slots.ts";
import type { StepReply } from "./workflow-step-client.ts";
import { pgWorkflowStore } from "./workflow-store-pg.ts";
import type { JsonObject } from "@crm/workflows/json";
import { SYSTEM_PRESETS, presetByKey, updatePlan } from "@crm/workflows/presets";
import { pgWorkflowAdminStore } from "./workflow-admin-store-pg.ts";
import { derivedDraft } from "./workflow-draft-columns.ts";
import { definitionJson } from "./workflow-store.ts";

/**
 * The engine against real Postgres and Redis (spec 11, engine). It runs only when the local
 * infrastructure is up and the database has the workflow tables; otherwise it skips. It never
 * touches the app database by default: point WORKFLOW_TEST_DATABASE_URL at a local database with
 * this branch's migrations (`DATABASE_URL=… bun run db:migrate` in packages/core).
 */

const DATABASE_URL =
  process.env["WORKFLOW_TEST_DATABASE_URL"] ??
  "postgresql://postgres:postgres@localhost:55432/crm_workflows_engine_test";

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
    const { queue, jobs } = createWorkflowQueue(REDIS_URL, `crm-test-${workspaceId}`);

    try {
      await jobs.provision(workspaceId);
      await jobs.provision(workspaceId);
      const waiting = await queue.getWaiting();

      expect(waiting.map((job) => job.data)).toEqual([{ kind: "provision", workspaceId }]);
    } finally {
      await queue.obliterate();
      await queue.close();
    }
  });

  let sessionResult: JsonObject = { outcome: "complete", summary: "Found it." };

  const recordIds = Array.from({ length: 25 }, (_, index) => `com_${index}`);

  const store = pgWorkflowStore(pool, () => createId(ID_PREFIXES.workflow_event));

  const engine = makeWorkflowEngine({
    store,
    slots: createRedisSlots(redis, `crm-test-${workspaceId}`),
    kv: createMemoryKv(),
    jobs: {
      run: async (runId, at) => {
        queued.push({ runId, at });
      },
      wake: async () => {},
    },
    runStep: async (request): Promise<StepReply> => ({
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
    sessions: {
      start: async () => `wrun_${crypto.randomUUID()}`,
      read: async () => ({ turn: "settled", outcome: "completed", result: sessionResult }),
      end: async () => {},
    },
    mintToken: async () => "token",
    apiUrl: "http://api.test",
    readOnlyTool: (tool) => tool.startsWith("get_"),
    newId: (kind: EngineIdKind) => createId(ID_PREFIXES[kind]),
    now: Date.now,
    log: () => {},
    sleep: async () => {},
    retryWaitsMs: [1, 1],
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

    expect(await engine.provisionWorkspace(workspaceId)).toBe(SYSTEM_PRESETS.length);
    expect(await engine.provisionWorkspace(workspaceId)).toBe(0);

    await store.recordEvents([
      { workspaceId, type: "company.created", subjectId: companyId, actorUserId: userId },
    ]);

    // Two dispatchers at once: one run.
    await Promise.all([engine.dispatch(), engine.dispatch()]);

    const runs = await pool.query("SELECT id, acts_as FROM workflow_run WHERE workspace_id = $1", [
      workspaceId,
    ]);

    expect(runs.rowCount).toBe(1);

    await drain();

    const runId = String(runs.rows[0]?.id);
    const research = (await store.steps(runId)).find((step) => step.nodeKey === "research");

    expect((await store.run(runId))?.status).toBe("waiting");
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

    expect((await store.run(runId))?.status).toBe("succeeded");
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
    const workflow = await store.presetWorkflow(workspaceId, "research-company");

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
      workflowId: (await store.presetWorkflow(workspaceId, "fill-field"))?.id ?? "",
      kind: "manual",
      input: { field_id: "fld_1" },
      startedBy: userId,
    });

    if (!started.ok) throw new Error(started.message);

    await drain();

    const items = await store.items(started.runId, "fill");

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

    expect((await store.run(started.runId))?.status).toBe("succeeded");
    expect(
      (await store.steps(started.runId)).find((step) => step.nodeKey === "fill")?.output,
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
      workflowId: (await store.presetWorkflow(workspaceId, "fill-field"))?.id ?? "",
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
    const workflow = await store.presetWorkflow(workspaceId, "research-deal");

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

    const stalled = await store.stalledSteps(new Date());

    expect(stalled).toContainEqual({ runId: run.id, nodeKey: "stuck", itemIndex: 0 });
    expect(await store.idleWaits(new Date(), new Date())).toContain(run.id);

    // A lease that ends later means the run waits on purpose.
    await pool.query(
      `UPDATE workflow_step_item SET status = 'waiting', lease_until = $2
        WHERE run_id = $1 AND node_key = 'stuck'`,
      [run.id, later],
    );
    expect(await store.idleWaits(new Date(), new Date())).not.toContain(run.id);

    await pool.query("DELETE FROM workflow_step_item WHERE run_id = $1 AND node_key = 'stuck'", [
      run.id,
    ]);
    await pool.query("UPDATE workflow_run SET status = 'succeeded' WHERE id = $1", [run.id]);
  });

  test("the open-record queries page in creation order and leave records with a live run", async () => {
    const research = await store.presetWorkflow(workspaceId, "research-company");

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

    const first = await store.pendingRecords(1000);

    expect(mine(first)).toEqual(ids);

    const firstOpen = first.find((record) => record.id === ids[0]);

    if (!firstOpen) throw new Error("no record");

    expect(mine(await store.pendingRecords(1000, firstOpen))).toEqual(ids.slice(1));

    // A live research run about a record takes it out of the open lists.
    const started = await engine.startRun({
      workspaceId,
      workflowId: research.id,
      kind: "manual",
      input: { company_id: ids[1] ?? "" },
      startedBy: userId,
    });

    expect(started.ok).toBe(true);
    expect(await store.hasLiveRun(workspaceId, research.id, "company", ids[1] ?? "")).toBe(true);
    const others = ids.filter((_, index) => index !== 1);

    expect(mine(await store.pendingRecords(1000))).toEqual(others);
    expect(mine(await store.staleRecords(new Date(), 1000))).toEqual(others);
    expect(mine(await store.unresearchedRecords(workspaceId, "company", 1000))).toEqual(others);

    if (started.ok) await engine.cancelRun(started.runId, workspaceId);

    // The canceled run is the record's last research run, and its final mirror was lost.
    await pool.query("UPDATE company SET enrichment_status = 'running' WHERE id = $1", [ids[1]]);
    const stale = await store.staleRecords(new Date(), 1000);

    expect(stale.find((record) => record.id === ids[1])?.lastRun).toMatchObject({
      status: "canceled",
    });

    await pool.query("DELETE FROM company WHERE id = ANY($1::text[])", [ids]);
  });

  test("slots on Redis keep each workflow's limit and renew a held slot", async () => {
    const slots = createRedisSlots(redis, `crm-test-${workspaceId}`);
    const at = Date.now();

    expect(await slots.acquire(workspaceId, "wfk_x", "a", at, at + 60_000, 1)).toBe(true);
    expect(await slots.acquire(workspaceId, "wfk_x", "b", at, at + 60_000, 1)).toBe(false);
    expect(await slots.acquire(workspaceId, "wfk_x", "a", at, at + 120_000, 1)).toBe(true);
    // A lapsed lease frees its slot.
    expect(await slots.acquire(workspaceId, "wfk_x", "b", at + 130_000, at + 200_000, 1)).toBe(
      true,
    );
    await slots.release(workspaceId, "wfk_x", "b");
    expect(await slots.acquire(workspaceId, "wfk_x", "c", at, at + 60_000, 1)).toBe(true);
    await slots.release(workspaceId, "wfk_x", "c");
  });

  test("provisioning and preset updates write the synced draft columns (ADR 0042)", async () => {
    const preset = presetByKey("research-contact");
    const workflow = await store.presetWorkflow(workspaceId, "research-contact");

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
      const current = await store.presetWorkflow(workspaceId, "research-contact");

      if (!current) throw new Error("preset missing");

      const plan = updatePlan(
        current,
        next,
        await store.latestRevision(current.id),
        await store.triggers(current.id),
        {
          newId: (kind) =>
            createId(
              ID_PREFIXES[kind === "workflowTrigger" ? "workflow_trigger" : "workflow_version"],
            ),
          now: new Date(),
        },
      );

      if (!plan) throw new Error("no update plan");

      return store.applyPresetUpdate(current.id, current.presetVersion, plan);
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
    const edited = await pgWorkflowAdminStore(pool).editDraft(
      workspaceId,
      workflow.id,
      { id: createId(ID_PREFIXES.workflow_draft_checkpoint), createdBy: userId },
      5,
      () => ({ ok: true, draft: definitionJson(renamed("edited").definition), label: "Edit" }),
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
});
