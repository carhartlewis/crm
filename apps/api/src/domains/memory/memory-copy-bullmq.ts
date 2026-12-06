import { DelayedError, Queue, Worker } from "bullmq";
import { Clock, Effect, Option } from "effect";
import { BULL_PREFIX, bullConnection as connection } from "../../platform/bullmq-connection.ts";
import { releaseCall, storeCall } from "../../platform/failures.ts";
import { makeRunner } from "../../platform/runtime.ts";
import type { MemoryCopiesService } from "./memory-copies.ts";
import {
  COPY_CONCURRENCY,
  type CopyAgain,
  type MemoryCopyJob,
  parseCopyJob,
} from "./memory-copy.ts";

/**
 * The memory copy queue on BullMQ (ADR 0030, 0037, 0062), through Bun's native Redis client
 * (`createBunRedisClient`). One job per memory (job id = namespace) and one global limit; copy
 * jobs are short, so there are no per-workspace slots.
 */

/** BullMQ's queue name (no `:` allowed); its keys live under `comp:bull`. */
export const MEMORY_COPY_QUEUE = "memory-copy";

/** The queue, closed with the calling scope. */
export const bullmqCopies = Effect.fnUntraced(function* (redisUrl: string, prefix = BULL_PREFIX) {
  const queue = yield* Effect.acquireRelease(
    Effect.sync(() => new Queue(MEMORY_COPY_QUEUE, { connection: connection(redisUrl), prefix })),
    (opened) => releaseCall("memory.copies.queue.close", () => opened.close()),
  );

  const enqueue: MemoryCopiesService["enqueue"] = (job, delayMs = 0) =>
    storeCall("memory.copies.enqueue", async () => {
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
    });

  /**
   * Runs copy jobs, up to `COPY_CONCURRENCY` at once across every API instance. A job that should
   * run again (a source still processing, or a write while it read) goes back to the delayed set
   * with its new state. Closing the worker lets running copies finish first.
   */
  const work = Effect.fnUntraced(function* (
    run: (job: MemoryCopyJob) => Effect.Effect<CopyAgain | null>,
    startup: Effect.Effect<unknown>,
  ) {
    const runner = yield* makeRunner();

    const log = (message: string, cause?: unknown) =>
      runner.fork(
        "memory copy",
        cause === undefined ? Effect.logInfo(message) : Effect.logWarning(message, cause),
      );

    yield* storeCall("memory.copies.concurrency", () =>
      queue.setGlobalConcurrency(COPY_CONCURRENCY),
    );

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const worker = new Worker(
          MEMORY_COPY_QUEUE,
          async (job, token) => {
            const data = Option.getOrNull(parseCopyJob(job.data));

            if (!data) {
              log(`memory copy: dropped job ${job.id ?? "?"} with unreadable data`);

              return;
            }

            // The next run's time is read from the Effect `Clock`.
            const again = await runner.run(
              Effect.flatMap(run(data), (next) =>
                next
                  ? Effect.map(Clock.currentTimeMillis, (now) => ({
                      ...next,
                      at: now + next.delayMs,
                    }))
                  : Effect.succeed(null),
              ),
            );

            if (again) {
              await job.updateData(again.job);
              await job.moveToDelayed(again.at, token);

              throw new DelayedError();
            }
          },
          { connection: connection(redisUrl), prefix, concurrency: COPY_CONCURRENCY },
        );

        worker.on("failed", (job, cause) =>
          log(`memory copy: job ${job?.id ?? "?"} failed`, cause),
        );
        worker.on("error", (cause) => log("memory copy: worker error", cause));

        return worker;
      }),
      (worker) => releaseCall("memory.copies.worker.close", () => worker.close()),
    );

    yield* Effect.forkScoped(startup);
  });

  return { enqueue, work } satisfies MemoryCopiesService;
});
