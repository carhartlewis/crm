import { createBunRedisClient, DelayedError, Queue, Worker } from "bullmq";
import { RedisClient } from "bun";
import { Option } from "effect";
import {
  COPY_CONCURRENCY,
  type CopyAgain,
  type MemoryCopyJob,
  type MemoryCopyQueue,
  parseCopyJob,
} from "./memory-copy.ts";

/**
 * The memory copy queue on BullMQ (ADR 0030, 0037), through Bun's native Redis client
 * (`createBunRedisClient`). One job per memory (job id = namespace) and one global limit; copy
 * jobs are short, so there are no per-workspace slots.
 */

/** BullMQ's queue name (no `:` allowed); its keys live under `comp:bull`. */
export const MEMORY_COPY_QUEUE = "memory-copy";
const PREFIX = "comp:bull";

/** A Bun Redis connection for BullMQ; BullMQ duplicates it for the worker's blocking reads. */
const connection = (redisUrl: string) => createBunRedisClient(new RedisClient(redisUrl));

export function createCopyQueue(redisUrl: string, prefix = PREFIX) {
  const queue = new Queue(MEMORY_COPY_QUEUE, { connection: connection(redisUrl), prefix });

  const copies: MemoryCopyQueue = {
    enqueue: async (job, delayMs = 0) => {
      const waiting = await queue.getJob(job.namespace);

      // A write while the job waits out a delay: it runs now, from the start. The job may finish
      // in between; then it is added again below.
      if (waiting && delayMs === 0 && (await waiting.isDelayed())) {
        try {
          await waiting.updateData(job);
          await waiting.promote();

          return;
        } catch {
          // Gone or already running: fall through.
        }
      }

      // A no-op while a job with this id waits or runs. Done jobs are removed, so the memory can
      // be queued again later.
      await queue.add(MEMORY_COPY_QUEUE, job, {
        jobId: job.namespace,
        delay: delayMs,
        removeOnComplete: true,
        removeOnFail: true,
      });
    },
  };

  return { copies, queue };
}

/**
 * Runs copy jobs, up to `COPY_CONCURRENCY` at once across every API instance. A job that should
 * run again (a source still processing, or a write while it read) goes back to the delayed set
 * with its new state.
 */
export async function startCopyWorker(
  redisUrl: string,
  queue: Queue,
  run: (job: MemoryCopyJob) => Promise<CopyAgain | null>,
  log: (message: string, cause?: unknown) => void,
  prefix = PREFIX,
) {
  await queue.setGlobalConcurrency(COPY_CONCURRENCY);

  const worker = new Worker(
    MEMORY_COPY_QUEUE,
    async (job, token) => {
      const data = Option.getOrNull(parseCopyJob(job.data));

      if (!data) {
        log(`memory copy: dropped job ${job.id ?? "?"} with unreadable data`);

        return;
      }

      const again = await run(data);

      if (again) {
        await job.updateData(again.job);
        await job.moveToDelayed(Date.now() + again.delayMs, token);

        throw new DelayedError();
      }
    },
    { connection: connection(redisUrl), prefix, concurrency: COPY_CONCURRENCY },
  );

  worker.on("failed", (job, cause) => log(`memory copy: job ${job?.id ?? "?"} failed`, cause));
  worker.on("error", (cause) => log("memory copy: worker error", cause));

  return worker;
}
