import { type Job, Queue, Worker } from "bullmq";
import { Config, Effect, Option, Redacted, Schema } from "effect";
import { AppConfig } from "../../config.ts";
import { BULL_PREFIX, bullConnection } from "../../platform/bullmq-connection.ts";
import { dieOnStoreError, storeCall } from "../../platform/failures.ts";
import { makeRunner } from "../../platform/runtime.ts";
import type { ScanJobHandlers, ScanJobsService } from "./scan-jobs.ts";

/**
 * The `scans` queue (spec 9.1.5), on the shared Bun Redis connection under `comp:bull`. BullMQ
 * `attempts` stays 1: a failed scan is a `failed` row, and the next one comes at its interval.
 * The worker runs each job through a runner of the layer that starts it (`Scans`), so a job keeps
 * that layer's logger and stops when it closes.
 *
 * | job         | added by                          | job id         | does                          |
 * | ----------- | --------------------------------- | -------------- | ----------------------------- |
 * | `scan-tick` | every 5 minutes                   | scheduler      | due scans, ended leases       |
 * | `scan`      | `scan-tick`, Scan now, a connect  | `scan.<scanId>`| one scan, steps 1 to 5        |
 */

export const SCANS_QUEUE = "scans";

const EVERY_FIVE_MINUTES_MS = 5 * 60_000;

const Data = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("scan-tick") }),
  // Only the scan id: credentials never go into a job.
  Schema.Struct({ kind: Schema.Literal("scan"), scanId: Schema.String }),
]);

const decodeJob = Schema.decodeUnknownOption(Data);

const done = { attempts: 1, removeOnComplete: true, removeOnFail: true } as const;

/** Scans that run at once across every API instance (BullMQ's global concurrency). */
const ScanConcurrency = Config.Int("SCAN_CONCURRENCY").pipe(Config.withDefault(4));

/** BullMQ refuses a custom job id with a colon unless it has exactly three parts: dots. */
export const scanJobId = (scanId: string) => `scan.${scanId}`;

/** The queue, and its `scan` job as an effect. */
export function createScansQueue(redisUrl: string, prefix = BULL_PREFIX) {
  const queue = new Queue(SCANS_QUEUE, { connection: bullConnection(redisUrl), prefix });

  const jobs: Pick<ScanJobsService, "scan"> = {
    scan: (scanId) =>
      storeCall("scans.queue.add", () =>
        queue.add("scan", { kind: "scan", scanId }, { jobId: scanJobId(scanId), ...done }),
      ).pipe(Effect.asVoid),
  };

  return { queue, jobs };
}

/** Runs one job; exported for tests. `dropped` when its data does not decode. */
export const handleScanJob = Effect.fnUntraced(function* (
  queued: Pick<Job, "data">,
  handlers: ScanJobHandlers,
) {
  const job = Option.getOrNull(decodeJob(queued.data));

  if (!job) return "dropped" as const;

  if (job.kind === "scan-tick") yield* handlers.tick;
  else yield* handlers.scan(job.scanId);

  return "done" as const;
});

/** The queue, its tick scheduler, and a worker of up to `SCAN_CONCURRENCY` scans at once. */
export const bullmqScanJobs = Effect.gen(function* () {
  const { redisUrl } = yield* AppConfig;
  const concurrency = yield* ScanConcurrency;
  const url = Redacted.value(redisUrl);

  const { queue, jobs } = yield* Effect.acquireRelease(
    Effect.sync(() => createScansQueue(url)),
    (open) => storeCall("scans.queue.close", () => open.queue.close()).pipe(Effect.ignore),
  );

  yield* storeCall("scans.queue.scheduler", () =>
    queue.upsertJobScheduler(
      "scan-tick",
      { every: EVERY_FIVE_MINUTES_MS },
      { name: "scan-tick", data: { kind: "scan-tick" }, opts: done },
    ),
  ).pipe(dieOnStoreError);

  const work = Effect.fnUntraced(function* (handlers: ScanJobHandlers) {
    const runner = yield* makeRunner();

    yield* storeCall("scans.queue.concurrency", () => queue.setGlobalConcurrency(concurrency)).pipe(
      dieOnStoreError,
    );

    // Closing the worker lets running scans finish first.
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const worker = new Worker(
          SCANS_QUEUE,
          async (job: Job) => {
            const result = await runner.run(handleScanJob(job, handlers));

            if (result === "dropped") {
              runner.fork(
                "scans: log",
                Effect.logWarning(`scans: dropped job ${job.id ?? "?"} with unreadable data`),
              );
            }
          },
          {
            connection: bullConnection(url),
            prefix: BULL_PREFIX,
            concurrency,
            // A scan holds its job for up to an hour; the lease in `vendor_scan` guards it.
            lockDuration: 5 * 60_000,
            maxStalledCount: 1,
          },
        );

        worker.on("failed", (job, cause) =>
          runner.fork(
            "scans: log",
            Effect.logWarning(`scans: job ${job?.id ?? "?"} failed`, cause),
          ),
        );
        worker.on("error", (cause) =>
          runner.fork("scans: log", Effect.logWarning("scans: worker error", cause)),
        );

        return worker;
      }),
      (worker) => storeCall("scans.worker.close", () => worker.close()).pipe(Effect.ignore),
    );
  });

  const service: ScanJobsService = { scan: jobs.scan, work };

  return service;
});
