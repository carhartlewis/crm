import { Context, Effect, Layer, Option, Redacted } from "effect";
import { AppConfig } from "../../config.ts";
import type { StoreError } from "../../platform/failures.ts";
import { WorkflowQueue } from "../workflows/engine/workflow-queue.ts";
import { openHubQueue } from "./hub-bullmq.ts";
import type { DeliveryKey, StaleListenerState } from "./hub-store.ts";

/**
 * How the hub queues its own work (ADR 0054, spec 8.5): BullMQ in the API (`hub-bullmq.ts`),
 * lists in tests. Jobs are wake-ups only; retry state lives in `hub_delivery`.
 */
export interface HubQueueService {
  /** A `deliver` job for one key, deduplicated per key, after `delayMs`. */
  readonly deliver: (key: DeliveryKey, delayMs: number) => Effect.Effect<void, StoreError>;
  /** A `reconcile` job; `tag` is the version or the day, so each runs once. */
  readonly reconcile: (
    state: StaleListenerState,
    daily: boolean,
    tag: string,
  ) => Effect.Effect<void, StoreError>;
  /** The deduplicated `dispatch` job. */
  readonly wake: () => Effect.Effect<void, StoreError>;
  /** A workspace's `provision` job: its system workflows (ADR 0057). */
  readonly provision: (workspaceId: string) => Effect.Effect<void, StoreError>;
  /** The engine's `run` job; null while the engine is off, and runs wait `queued` for it. */
  readonly run: ((runId: string) => Effect.Effect<void, StoreError>) | null;
}

export class HubQueue extends Context.Service<HubQueue, HubQueueService>()(
  "@comp/api/hub/HubQueue",
) {
  /**
   * The `hub` queue on Redis, closed with the layer. Without `AGENT_PROXY_SECRET` the engine is
   * off: runs stay `queued`, and its reaper queues them once it starts.
   */
  static readonly layer = Layer.effect(
    HubQueue,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const workflows = yield* WorkflowQueue;
      const jobs = yield* openHubQueue(Redacted.value(config.redisUrl));

      return HubQueue.of({
        ...jobs,
        run: Option.isSome(config.agentProxySecret) ? (runId) => workflows.run(runId) : null,
      });
    }),
  );
}
