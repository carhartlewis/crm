import { Effect } from "effect";
import type { MemoryCopiesService } from "./memory-copies.ts";
import type { MemoryCopyJob } from "./memory-copy.ts";

export interface QueuedCopy {
  readonly job: MemoryCopyJob;
  readonly delayMs: number;
}

/**
 * In-memory `MemoryCopies` for tests, with BullMQ's rules for one job per memory. Nothing runs by
 * itself, and it has no worker: a test takes the queued jobs and runs them.
 */
export function createInMemoryCopyQueue() {
  const queued = new Map<string, QueuedCopy>();
  let added = 0;

  const copies: MemoryCopiesService = {
    enqueue: (job, delayMs = 0) =>
      Effect.sync(() => {
        const waiting = queued.get(job.namespace);

        added += 1;

        if (!waiting) queued.set(job.namespace, { job, delayMs });
        else if (waiting.delayMs > 0 && delayMs === 0) {
          queued.set(job.namespace, { job, delayMs: 0 });
        }
      }),
    work: () => Effect.void,
  };

  return {
    copies,
    /** The queued jobs, oldest first. */
    queued: () => [...queued.values()],
    /** Every enqueue call, including those a waiting job absorbed. */
    added: () => added,
    /** Takes the queued jobs off the queue, as a worker would. */
    take() {
      const jobs = [...queued.values()];

      queued.clear();

      return jobs;
    },
  };
}
