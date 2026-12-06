import type { Queue } from "bullmq";
import { Context, Effect, Layer, Redacted } from "effect";
import { AppConfig } from "../../../config.ts";
import type { StoreError } from "../../../platform/failures.ts";
import { makeWorkflowQueue } from "./engine-bullmq.ts";

/**
 * The `workflows` queue as an Effect service (ADR 0054, spec 8.1): a run's next pass.
 * Provisioning is on the hub's queue (ADR 0057). The hub adds a `run` job for each run its
 * dispatch plans while the engine is on; `WorkflowEngine` runs the worker. Producers need no
 * worker.
 */
export interface WorkflowQueueService {
  readonly queue: Queue;
  /** Adds a `run` job, delayed until `at` when given. */
  readonly run: (runId: string, at?: number) => Effect.Effect<void, StoreError>;
}

export class WorkflowQueue extends Context.Service<WorkflowQueue, WorkflowQueueService>()(
  "@comp/api/workflows/WorkflowQueue",
) {
  /** The queue on its own connection, closed with the layer. */
  static readonly layer = Layer.effect(
    WorkflowQueue,
    Effect.gen(function* () {
      const config = yield* AppConfig;

      return WorkflowQueue.of(yield* makeWorkflowQueue(Redacted.value(config.redisUrl)));
    }),
  );
}
