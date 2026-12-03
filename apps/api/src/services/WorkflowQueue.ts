import type { Queue } from "bullmq";
import { Context, Effect, Layer, Redacted } from "effect";
import { AppConfig } from "../config.ts";
import { createWorkflowQueue, type WorkflowQueueJobs } from "./workflow-bullmq.ts";

/**
 * The `workflows` queue as an Effect service (ADR 0054, spec 8.1): a run's next pass and a
 * workspace's provisioning. The hub adds a `run` job for each run its dispatch plans while the
 * engine is on; `WorkflowEngine` runs the worker. Producers need no worker.
 */
export interface WorkflowQueueService extends WorkflowQueueJobs {
  readonly queue: Queue;
}

export class WorkflowQueue extends Context.Service<WorkflowQueue, WorkflowQueueService>()(
  "@comp/api/services/WorkflowQueue",
) {
  static readonly layer = Layer.effect(
    WorkflowQueue,
    Effect.gen(function* () {
      const config = yield* AppConfig;

      const { queue, jobs } = yield* Effect.acquireRelease(
        Effect.sync(() => createWorkflowQueue(Redacted.value(config.redisUrl))),
        ({ queue: open }) => Effect.promise(() => open.close()),
      );

      return WorkflowQueue.of({ queue, run: jobs.run, provision: jobs.provision });
    }),
  );
}
