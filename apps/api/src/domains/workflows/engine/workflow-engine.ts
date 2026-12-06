import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { AppConfig } from "../../../config.ts";
import { dieOnStoreError } from "../../../platform/failures.ts";
import { Kv } from "../../../platform/kv.ts";
import { makeRunner } from "../../../platform/runtime.ts";
import { Hub } from "../../hub/hub.ts";
import { WorkflowStore } from "../workflow-store.ts";
import { recover } from "./context.ts";
import { EngineCore } from "./engine.ts";
import { drainResearchQueue, startWorkflowWorker, upsertSchedulers } from "./engine-bullmq.ts";
import { effectKv } from "./kv-adapter.ts";
import { CUTOVER_MARK } from "./keys.ts";
import type { SettleInput, SettleResult, StartRunInput } from "./types.ts";
import { WorkflowQueue } from "./workflow-queue.ts";

/**
 * The workflow engine as the app uses it (spec 5). It runs in the API process where the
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

type Started = { readonly runId: string; readonly existing: boolean };

export interface WorkflowEngineService {
  /** False when the engine is off (no agent secret). */
  readonly available: boolean;
  /**
   * A manual run or a preview. The same `requestKey`, or a live run with the same `dedupeKey`,
   * returns that run with `existing: true`. The caller checks who may start it.
   */
  readonly startRun: (input: StartRunInput) => Effect.Effect<Started, WorkflowRunRefused>;
  /** A manual run of the workspace's system workflow with this preset key, when it has one. */
  readonly startPresetRun: (
    input: Omit<StartRunInput, "workflowId"> & { readonly presetKey: string },
  ) => Effect.Effect<Started, WorkflowRunRefused>;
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
  readonly settle: (workspaceId: string, input: SettleInput) => Effect.Effect<SettleResult>;
  /** Whether a run in this workspace is still live: the step gateway serves only live runs. */
  readonly runLive: (runId: string, workspaceId: string) => Effect.Effect<boolean>;
}

const unavailable = new WorkflowRunRefused({
  reason: "unavailable",
  message: "Workflows are not set up on this server.",
});

const off: WorkflowEngineService = {
  available: false,
  startRun: () => Effect.fail(unavailable),
  startPresetRun: () => Effect.fail(unavailable),
  cancelRun: () => Effect.succeed({ canceled: false, txid: null }),
  wake: () => Effect.void,
  settle: () =>
    Effect.succeed({
      ok: false,
      status: 404,
      message: "Workflows are not set up on this server.",
    }),
  runLive: () => Effect.succeed(false),
};

export class WorkflowEngine extends Context.Service<WorkflowEngine, WorkflowEngineService>()(
  "@comp/api/workflows/WorkflowEngine",
) {
  /**
   * Needs `EngineCore` (and its ports), `WorkflowStore`, `WorkflowQueue`, `Hub` and `Kv`. With
   * the agent secret it runs the worker, the minute schedulers and the cut-over in its scope.
   */
  static readonly layer = Layer.effect(
    WorkflowEngine,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const engine = yield* EngineCore;
      const store = yield* WorkflowStore;
      const workflowQueue = yield* WorkflowQueue;
      const hub = yield* Hub;
      const kv = effectKv(yield* Kv);

      if (Option.isNone(config.agentProxySecret)) return WorkflowEngine.of(off);

      const redisUrl = Redacted.value(config.redisUrl);
      const runner = yield* makeRunner();

      yield* startWorkflowWorker(
        redisUrl,
        workflowQueue.queue,
        config.workflowsConcurrency,
        { scheduleTick: engine.scheduleTick, reap: engine.reap, advance: engine.advance },
        runner,
      ).pipe(Effect.orDie);

      yield* upsertSchedulers(workflowQueue.queue).pipe(Effect.orDie);

      // The one-off research cut-over, off the start path. Provisioning is the hub's (ADR 0057).
      yield* Effect.gen(function* () {
        if (!(yield* kv.get(CUTOVER_MARK))) yield* drainResearchQueue(redisUrl);

        yield* engine.cutOver();
      }).pipe(
        recover("workflows: research cut-over failed", Effect.void),
        Effect.delay("3 seconds"),
        Effect.forkScoped,
      );

      const startRun = Effect.fn("WorkflowEngine.startRun")(function* (input: StartRunInput) {
        const result = yield* engine.startRun(input);

        if (!result.ok)
          return yield* new WorkflowRunRefused({ reason: result.reason, message: result.message });

        return { runId: result.runId, existing: result.existing };
      });

      return WorkflowEngine.of({
        available: true,
        startRun,
        startPresetRun: Effect.fn("WorkflowEngine.startPresetRun")(function* ({
          presetKey,
          ...input
        }: Omit<StartRunInput, "workflowId"> & { readonly presetKey: string }) {
          const workflow = yield* store.presetWorkflow(input.workspaceId, presetKey);

          if (!workflow)
            return yield* new WorkflowRunRefused({
              reason: "not_found",
              message: "Workflow not found",
            });

          return yield* startRun({ ...input, workflowId: workflow.id });
        }, dieOnStoreError),
        cancelRun: engine.cancelRun,
        wake: hub.wake,
        settle: engine.settle,
        runLive: engine.runLive,
      });
    }),
  );
}
