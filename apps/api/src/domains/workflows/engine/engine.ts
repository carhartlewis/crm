import type { WorkflowNode } from "@comp/workflows/definition";
import { grantsCanWrite } from "@comp/workflows/grants";
import { Context, Effect, Layer } from "effect";
import { dieOnStoreError } from "../../../platform/failures.ts";
import { WorkflowStore } from "../workflow-store.ts";
import { advance } from "./advance.ts";
import { settle } from "./agent.ts";
import type { EngineDeps } from "./context.ts";
import { LIVE_STATUSES } from "./keys.ts";
import { EngineSettings, StepAccess } from "./ports.ts";
import { reap } from "./reaper.ts";
import { cutOver } from "./research.ts";
import { cancelRun, scheduleTick, startRun } from "./runs.ts";
import type {
  ReapSummary,
  SettleInput,
  SettleResult,
  StartRunInput,
  StartRunResult,
} from "./types.ts";

/**
 * The workflow engine (spec 5): the schedule tick, run advancement, settle, the reaper and
 * the research cut-over, over its store, slots, job queue, step runner and agent sessions.
 * BullMQ calls into it (`engine-bullmq.ts` through `WorkflowEngine`); tests call it directly
 * with in-memory parts. All retry state lives in Postgres: BullMQ jobs are only wake-ups, and
 * every job may run twice.
 */
export interface EngineCoreService {
  /** Starts the runs of schedule triggers that are due; how many it started. */
  readonly scheduleTick: () => Effect.Effect<number>;
  /** A manual run or a preview; a refusal is a result, not a failure. */
  readonly startRun: (input: StartRunInput) => Effect.Effect<StartRunResult>;
  /**
   * Stops a run: no new steps or items start; running ones finish (spec 4.4). The txid is the
   * transaction that marked the run canceled; null when nothing changed.
   */
  readonly cancelRun: (
    runId: string,
    workspaceId?: string,
  ) => Effect.Effect<{ readonly canceled: boolean; readonly txid: number | null }>;
  /** One `run` job. `busy` when the workflow has no free slot: the worker delays the job. */
  readonly advance: (runId: string) => Effect.Effect<"busy" | "done">;
  /** The agent's `workflow-settle` hook: a turn of an agent step's session ended. */
  readonly settle: (workspaceId: string, input: SettleInput) => Effect.Effect<SettleResult>;
  readonly reap: () => Effect.Effect<ReapSummary>;
  /** The one-off research cut-over (spec 10); how many runs it started. */
  readonly cutOver: () => Effect.Effect<number>;
  /** Whether a run in this workspace is still live: the step gateway serves only live runs. */
  readonly runLive: (runId: string, workspaceId: string) => Effect.Effect<boolean>;
  /** For the step gateway: whether a step's grants may write. */
  readonly canWrite: (node: WorkflowNode) => boolean;
}

export class EngineCore extends Context.Service<EngineCore, EngineCoreService>()(
  "@comp/api/workflows/EngineCore",
) {
  /**
   * Needs the engine's ports: `WorkflowStore`, `WorkflowSlots`, `Kv`, `EngineJobs`,
   * `StepRunner`, `AgentSessions`, `StepAccess` and `BrowserCapture`; memory ones in tests.
   */
  static readonly layer = Layer.effect(
    EngineCore,
    Effect.gen(function* () {
      const context = yield* Effect.context<EngineDeps>();
      const settings = yield* EngineSettings;
      const access = yield* StepAccess;
      const store = yield* WorkflowStore;

      /** Runs a part of the engine with the context the layer was built in. */
      const inEngine = <A, E>(self: Effect.Effect<A, E, EngineDeps>) =>
        self.pipe(Effect.provideContext(context), Effect.provideService(EngineSettings, settings));

      return EngineCore.of({
        scheduleTick: Effect.fn("EngineCore.scheduleTick")(
          function* () {
            return yield* scheduleTick();
          },
          inEngine,
          dieOnStoreError,
        ),
        startRun: Effect.fn("EngineCore.startRun")(
          function* (input: StartRunInput) {
            return yield* startRun(input);
          },
          inEngine,
          dieOnStoreError,
        ),
        cancelRun: Effect.fn("EngineCore.cancelRun")(
          function* (runId: string, workspaceId?: string) {
            return yield* cancelRun(runId, workspaceId);
          },
          inEngine,
          dieOnStoreError,
        ),
        advance: Effect.fn("EngineCore.advance")(
          function* (runId: string) {
            return yield* advance(runId);
          },
          inEngine,
          dieOnStoreError,
        ),
        settle: Effect.fn("EngineCore.settle")(
          function* (workspaceId: string, input: SettleInput) {
            return yield* settle(workspaceId, input);
          },
          inEngine,
          dieOnStoreError,
        ),
        reap: Effect.fn("EngineCore.reap")(
          function* () {
            return yield* reap();
          },
          inEngine,
          dieOnStoreError,
        ),
        cutOver: Effect.fn("EngineCore.cutOver")(
          function* () {
            return yield* cutOver();
          },
          inEngine,
          dieOnStoreError,
        ),
        runLive: Effect.fn("EngineCore.runLive")(function* (runId: string, workspaceId: string) {
          const run = yield* store.run(runId);

          return run?.workspaceId === workspaceId && LIVE_STATUSES.includes(run.status);
        }, dieOnStoreError),
        canWrite: (node) => grantsCanWrite(node.tools, access.readOnlyTool),
      });
    }),
  );
}
