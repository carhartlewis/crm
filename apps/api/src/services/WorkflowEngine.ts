import { mintAgentToken } from "@comp/core/auth/agent-token";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { RedisClient } from "bun";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { AppConfig } from "../config.ts";
import { liveBrowserCaptureStep } from "./browser-evidence/capture-step-live.ts";
import { CaptureRunnerPort } from "./browser-evidence/runner-port.ts";
import { BrowserSignins } from "./browser-signins.ts";
import { CompTools } from "./comp-tools.ts";
import { ConnectionsLive } from "./connections-live.ts";
import { Connections } from "./Connections.ts";
import { Evidence } from "./Evidence.ts";
import { EvidenceCaptures } from "./evidence-captures.ts";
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
 * dispatches events and plans their runs (ADR 0054), and provisions the system workflows (ADR
 * 0057). At startup the engine runs the research cut-over once.
 * Without `AGENT_PROXY_SECRET` there is no agent to run steps, so the engine is off: the hub still
 * plans event runs, which wait `queued` until the reaper here queues them, and starting a run is
 * refused.
 */

export class WorkflowRunRefused extends Schema.TaggedError<WorkflowRunRefused>()(
  "WorkflowRunRefused",
  {
    reason: Schema.Literals([
      "not_found",
      "not_published",
      "invalid",
      "unavailable",
      "not_runnable",
    ]),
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
  /** A manual run of the workspace's system workflow with this preset key, when it has one. */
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
      const captures = yield* EvidenceCaptures;
      const signins = yield* BrowserSignins;
      const captureRunner = yield* CaptureRunnerPort;
      const evidence = yield* Evidence;
      const connections = yield* Connections;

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
          provision: hub.provision,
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
        browserCapture: liveBrowserCaptureStep({
          pool,
          kv,
          vault: signins,
          runner: captureRunner,
          captures,
          evidence,
          slack: connections.slack,
          appUrl: config.authUrl.origin,
          log,
        }),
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
              },
              reap: async () => {
                await engine.reap();
              },
              advance: engine.advance,
            },
            log,
          ),
        ),
        (worker) => Effect.promise(() => worker.close()),
      );

      yield* Effect.promise(() => upsertSchedulers(workflowQueue.queue));

      // The one-off research cut-over. Provisioning is the hub's (ADR 0057).
      yield* Effect.promise(async () => {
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
            const workflow = yield* Effect.promise(() =>
              store.presetWorkflow(input.workspaceId, presetKey),
            );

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
        settle: engine.settle,
        runLive: async (runId, workspaceId) => {
          const run = await store.run(runId);

          return run?.workspaceId === workspaceId && LIVE_STATUSES.includes(run.status);
        },
      });
    }),
  ).pipe(
    Layer.provide([
      Postgres.layer,
      Kv.layer,
      Hub.layer,
      WorkflowQueue.layer,
      CompTools.layer,
      EvidenceCaptures.layer,
      BrowserSignins.layer,
      CaptureRunnerPort.layer,
      Evidence.layer,
      ConnectionsLive,
    ]),
  );
}
