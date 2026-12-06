import type { AgentTokenClaims } from "@comp/core/auth/agent-token";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../../platform/failures.ts";
import { Hub } from "../../hub/hub.ts";
import { makeStepAccess } from "./step-access-adapter.ts";
import type { EngineIdKind } from "./types.ts";
import { WorkflowQueue } from "./workflow-queue.ts";

/** How the engine queues its own work: BullMQ in the API, a list in tests. */
export interface EngineJobsService {
  /** Adds a `run` job, delayed until `at` when given. */
  readonly run: (runId: string, at?: number) => Effect.Effect<void, StoreError>;
  /** Wakes the hub's deduplicated `dispatch` job after a step's emits (`Hub.wake`). */
  readonly wake: () => Effect.Effect<void, StoreError>;
  /** Adds the workspace's `provision` job; the reaper asks for it when a research workflow is missing. */
  readonly provision: ((workspaceId: string) => Effect.Effect<void, StoreError>) | null;
}

export class EngineJobs extends Context.Service<EngineJobs, EngineJobsService>()(
  "@comp/api/workflows/EngineJobs",
) {
  /** `run` jobs on the `workflows` queue; `wake` and `provision` on the hub's. */
  static readonly layer = Layer.effect(
    EngineJobs,
    Effect.gen(function* () {
      const queue = yield* WorkflowQueue;
      const hub = yield* Hub;

      return EngineJobs.of({ run: queue.run, wake: hub.wake, provision: hub.provision });
    }),
  );
}

/** How step code reaches the API's step gateway (spec 5.2). */
export interface StepAccessService {
  /** Where step code reaches the API's step gateway. */
  readonly apiUrl: string;
  /** Whether a `comp__` tool is read-only (its `readOnlyHint`); unknown tools count as writes. */
  readonly readOnlyTool: (tool: string) => boolean;
  /** Signs a step token (`mintAgentToken` with the shared secret), valid from `now`. */
  readonly mintToken: (
    claims: AgentTokenClaims,
    now: number,
    ttlMs: number,
  ) => Effect.Effect<string, StoreError>;
}

export class StepAccess extends Context.Service<StepAccess, StepAccessService>()(
  "@comp/api/workflows/StepAccess",
) {
  static readonly layer = Layer.effect(StepAccess, makeStepAccess);
}

/** The engine's waits, window sizes and ids; tests make them small and predictable. */
export interface EngineSettingsService {
  /** Waits between the three infrastructure tries (spec 5.1). */
  readonly retryWaitsMs: readonly number[];
  /** Settle reads a session again after these waits while its stream has not caught up. */
  readonly settleReadWaitsMs: readonly number[];
  /** Finished runs one retention batch reads, kept ones included. */
  readonly pruneWindow: number;
  readonly newId: (kind: EngineIdKind) => string;
}

export const EngineSettings = Context.Reference<EngineSettingsService>(
  "@comp/api/workflows/EngineSettings",
  {
    defaultValue: () => ({
      retryWaitsMs: [1000, 4000],
      settleReadWaitsMs: [250, 750, 2000],
      pruneWindow: 2000,
      newId: (kind) => createId(ID_PREFIXES[kind]),
    }),
  },
);
