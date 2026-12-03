import { readableScopes } from "./mail-sync.ts";
import { mintAgentToken } from "@comp/core/auth/agent-token";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { RedisClient } from "bun";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { AppConfig } from "../config.ts";
import { CompTools } from "./comp-tools.ts";
import { Kv } from "./Kv.ts";
import { Postgres } from "./Postgres.ts";
import { drainResearchQueue, startWorkflowWorker, upsertSchedulers } from "./workflow-bullmq.ts";
import {
  CUTOVER_MARK,
  LIVE_STATUSES,
  makeWorkflowEngine,
  type SettleInput,
  type SettleResult,
  type StartRunInput,
} from "./workflow-engine.ts";
import { Hub } from "./hub/Hub.ts";
import { WorkflowQueue } from "./WorkflowQueue.ts";
import { eveAgentSessions } from "./workflow-sessions.ts";
import { createRedisSlots } from "./workflow-slots.ts";
import { httpRunStep } from "./workflow-step-client.ts";
import { pgWorkflowStore } from "./workflow-store-pg.ts";

/**
 * The workflow engine as an Effect service (spec 5). It runs in the API process where the
 * research worker ran: one BullMQ queue (`workflows`, owned by `WorkflowQueue`), a worker with
 * the global limit, and minute schedulers for the schedule tick and the reaper. The hub
 * dispatches events and plans their runs (ADR 0054). At startup it provisions system workflows
 * (once per preset version), archives retired presets, and runs the research cut-over once.
 * Without `AGENT_PROXY_SECRET` there is no agent to run steps, so the engine is off: the hub still
 * plans event runs, which wait `queued` until the reaper here queues them, and starting a run is
 * refused.
 */

export class WorkflowRunRefused extends Schema.TaggedError<WorkflowRunRefused>()(
  "WorkflowRunRefused",
  {
    reason: Schema.Literals(["not_found", "not_published", "invalid", "unavailable"]),
    message: Schema.String,
  },
) {}

export interface WorkflowEngineService {
  /** False when the engine is off (no agent secret). */
  readonly available: boolean;
  /**
   * A manual run or a preview. The same `requestKey`, or a live run with the same `dedupeKey`,
   * returns that run with `existing: true`. The caller checks who may start it.
   */
  readonly startRun: (
    input: StartRunInput,
  ) => Effect.Effect<{ readonly runId: string; readonly existing: boolean }, WorkflowRunRefused>;
  /** A manual run of the workspace's system workflow with this preset key (`fill-field`, `research-company`). */
  readonly startPresetRun: (
    input: Omit<StartRunInput, "workflowId"> & { readonly presetKey: string },
  ) => Effect.Effect<{ readonly runId: string; readonly existing: boolean }, WorkflowRunRefused>;
  /**
   * Stops a run in this workspace. Running steps and items finish. `canceled` is false (and
   * `txid` null) when it was not live; else `txid` is the write that canceled it.
   */
  readonly cancelRun: (
    runId: string,
    workspaceId: string,
  ) => Effect.Effect<{ readonly canceled: boolean; readonly txid: number | null }>;
  /** The deduplicated `dispatch` job, as after an event. */
  readonly wake: () => Effect.Effect<void>;
  /** Materializes every missing system workflow in the workspace (`workspace.created`). */
  readonly provisionWorkspace: (workspaceId: string) => Effect.Effect<void>;
  /** The agent's settle hook (`POST /api/agent/workflows/settle`). */
  readonly settle: (workspaceId: string, input: SettleInput) => Promise<SettleResult>;
  /** Whether a run in this workspace is still live: the step gateway serves only live runs. */
  readonly runLive: (runId: string, workspaceId: string) => Promise<boolean>;
}

const log = (message: string, cause?: unknown) =>
  void Effect.runFork(Effect.logWarning(message, cause));

const unavailable = () =>
  Effect.fail(
    new WorkflowRunRefused({
      reason: "unavailable",
      message: "Workflows are not set up on this server.",
    }),
  );

const off: WorkflowEngineService = {
  available: false,
  startRun: unavailable,
  startPresetRun: unavailable,
  cancelRun: () => Effect.succeed({ canceled: false, txid: null }),
  wake: () => Effect.void,
  provisionWorkspace: () => Effect.void,
  settle: async () => ({
    ok: false,
    status: 404,
    message: "Workflows are not set up on this server.",
  }),
  runLive: async () => false,
};

export class WorkflowEngine extends Context.Service<WorkflowEngine, WorkflowEngineService>()(
  "@comp/api/services/WorkflowEngine",
) {
  static readonly layer = Layer.effect(
    WorkflowEngine,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const pool = yield* Postgres;
      const kv = yield* Kv;
      const hub = yield* Hub;
      const workflowQueue = yield* WorkflowQueue;
      const compTools = yield* CompTools;

      if (Option.isNone(config.agentProxySecret)) return off;

      const secret = Redacted.value(config.agentProxySecret.value);
      const redisUrl = Redacted.value(config.redisUrl);

      const redis = yield* Effect.acquireRelease(
        Effect.sync(() => new RedisClient(redisUrl)),
        (client) => Effect.sync(() => client.close()),
      );

      // The gateway's read-only tools; a step's write grants are every other tool.
      const readOnly = new Set(
        compTools
          .forCaller({ userId: "", workspaceId: "" })
          .filter((entry) => entry.tool.annotations?.readOnlyHint === true)
          .map((entry) => entry.tool.name.replace(/^comp__/, "")),
      );

      const store = pgWorkflowStore(pool, () => createId(ID_PREFIXES.workflow_event));

      const engine = makeWorkflowEngine({
        store,
        slots: createRedisSlots(redis),
        kv,
        jobs: {
          run: workflowQueue.run,
          provision: workflowQueue.provision,
          wake: async () => hub.wake(),
        },
        runStep: httpRunStep(config.workflowsAgentUrl, secret),
        sessions: eveAgentSessions(config.agentUrl, secret),
        mintToken: (claims, ttlMs) => mintAgentToken(secret, claims, Date.now(), ttlMs),
        // The app origin proxies /api/*, so steps reach the gateway there.
        apiUrl: config.authUrl.origin,
        readOnlyTool: (tool) => readOnly.has(tool),
        newId: (kind) => createId(ID_PREFIXES[kind]),
        now: Date.now,
        log,
      });

      // Closing the worker lets running jobs finish first.
      yield* Effect.acquireRelease(
        Effect.promise(() =>
          startWorkflowWorker(
            redisUrl,
            workflowQueue.queue,
            config.workflowsConcurrency,
            {
              scheduleTick: async () => {
                await engine.scheduleTick();

                const { rows } = await pool.query<{ workspaceId: string; owner: string }>(
                  `SELECT w.workspace_id AS "workspaceId", b.user_id AS owner
                  FROM workflow w JOIN workflow_trigger t ON t.workflow_id=w.id AND t.type='event' AND t.enabled AND t.config->>'event'='mailbox.sync_due'
                  JOIN member m ON m."organizationId"=w.workspace_id JOIN mailbox b ON b.user_id=m."userId"
                  LEFT JOIN mailbox_cursor c ON c.mailbox_id=b.id AND c.workspace_id=w.workspace_id
                  WHERE w.preset_key='sync-google-mail' AND w.status='active' AND w.suspended_reason IS NULL
                    AND b.status='active' AND b.granted_scopes && $1 AND (c.synced_at IS NULL OR c.synced_at<now()-interval '60 seconds')
                    AND NOT EXISTS(SELECT 1 FROM workflow_event e WHERE e.workspace_id=w.workspace_id AND e.type='mailbox.sync_due' AND e.subject_id=b.user_id AND e.processed_at IS NULL)
                    AND NOT EXISTS(SELECT 1 FROM workflow_run r WHERE r.workflow_id=w.id AND r.subject_id=b.user_id AND r.status IN ('queued','running','waiting'))
                  GROUP BY w.workspace_id,b.user_id ORDER BY min(c.synced_at) NULLS FIRST,w.workspace_id,b.user_id LIMIT 200`,
                  [readableScopes],
                );

                await hub.recordNow(
                  rows.map(({ workspaceId, owner }) => ({
                    workspaceId,
                    type: "mailbox.sync_due",
                    subjectId: owner,
                    actorUserId: owner,
                    payload: {},
                  })),
                );
              },
              reap: async () => {
                await engine.reap();
              },
              advance: engine.advance,
              provision: async (workspaceId) => {
                await engine.provisionWorkspace(workspaceId);
              },
            },
            log,
          ),
        ),
        (worker) => Effect.promise(() => worker.close()),
      );

      yield* Effect.promise(() => upsertSchedulers(workflowQueue.queue));

      // System workflows for every workspace, then the one-off research cut-over.
      // Each part on its own: a failed preset update must not skip the cut-over.
      yield* Effect.promise(async () => {
        await engine
          .provisionAll()
          .catch((cause: unknown) => log("workflows: startup provisioning failed", cause));

        try {
          if (!(await kv.get(CUTOVER_MARK))) await drainResearchQueue(redisUrl);

          await engine.cutOver();
        } catch (cause) {
          log("workflows: research cut-over failed", cause);
        }
      }).pipe(Effect.delay("3 seconds"), Effect.forkScoped);

      const startRun = (input: StartRunInput) =>
        Effect.promise(() => engine.startRun(input)).pipe(
          Effect.flatMap((result) =>
            result.ok
              ? Effect.succeed({ runId: result.runId, existing: result.existing })
              : Effect.fail(
                  new WorkflowRunRefused({ reason: result.reason, message: result.message }),
                ),
          ),
        );

      return WorkflowEngine.of({
        available: true,
        startRun,
        startPresetRun: ({ presetKey, ...input }) =>
          Effect.gen(function* () {
            let workflow = yield* Effect.promise(() =>
              store.presetWorkflow(input.workspaceId, presetKey),
            );

            if (!workflow) {
              yield* Effect.promise(() => engine.provisionWorkspace(input.workspaceId));
              workflow = yield* Effect.promise(() =>
                store.presetWorkflow(input.workspaceId, presetKey),
              );
            }

            if (!workflow)
              return yield* new WorkflowRunRefused({
                reason: "not_found",
                message: "Workflow not found",
              });

            return yield* startRun({ ...input, workflowId: workflow.id });
          }),
        cancelRun: (runId, workspaceId) =>
          Effect.promise(() => engine.cancelRun(runId, workspaceId)),
        wake: () => Effect.sync(() => hub.wake()),
        provisionWorkspace: (workspaceId) =>
          Effect.promise(() => engine.provisionWorkspace(workspaceId)).pipe(Effect.asVoid),
        settle: engine.settle,
        runLive: async (runId, workspaceId) => {
          const run = await store.run(runId);

          return run?.workspaceId === workspaceId && LIVE_STATUSES.includes(run.status);
        },
      });
    }),
  ).pipe(
    Layer.provide([Postgres.layer, Kv.layer, Hub.layer, WorkflowQueue.layer, CompTools.layer]),
  );
}
