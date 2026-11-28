import type { MemoryCopyJob, MemoryCopyQueue } from "./memory-copy.ts";

export interface QueuedCopy {
  readonly job: MemoryCopyJob;
  readonly delayMs: number;
}

/**
 * In-memory `MemoryCopyQueue` for tests, with BullMQ's rules for one job per memory. Nothing runs
 * by itself: a test takes the queued jobs and runs them.
 */
export function createInMemoryCopyQueue() {
  const queued = new Map<string, QueuedCopy>();
  let added = 0;

  const queue: MemoryCopyQueue = {
    enqueue: async (job, delayMs = 0) => {
      const waiting = queued.get(job.namespace);

      added += 1;

      if (!waiting) queued.set(job.namespace, { job, delayMs });
      else if (waiting.delayMs > 0 && delayMs === 0) queued.set(job.namespace, { job, delayMs: 0 });
    },
  };

  return {
    queue,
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
