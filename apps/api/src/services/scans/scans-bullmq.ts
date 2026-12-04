import { type Job, Queue, Worker } from "bullmq";
import { Option, Schema } from "effect";
import { BULL_PREFIX, bullConnection } from "../bullmq-connection.ts";
import type { ScanJobs } from "./scan-core.ts";

/**
 * The `scans` queue (spec 9.1.5), on the shared Bun Redis connection under `comp:bull`. BullMQ
 * `attempts` stays 1: a failed scan is a `failed` row, and the next one comes at its interval.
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

export interface ScanJobHandlers {
  readonly tick: () => Promise<void>;
  readonly scan: (scanId: string) => Promise<void>;
}

/** BullMQ refuses a custom job id with a colon unless it has exactly three parts: dots. */
export const scanJobId = (scanId: string) => `scan.${scanId}`;

export function createScansQueue(redisUrl: string, prefix = BULL_PREFIX) {
  const queue = new Queue(SCANS_QUEUE, { connection: bullConnection(redisUrl), prefix });

  const jobs: ScanJobs = {
    scan: async (scanId) => {
      await queue.add("scan", { kind: "scan", scanId }, { jobId: scanJobId(scanId), ...done });
    },
  };

  return { queue, jobs };
}

export async function upsertScansScheduler(queue: Queue) {
  await queue.upsertJobScheduler(
    "scan-tick",
    { every: EVERY_FIVE_MINUTES_MS },
    { name: "scan-tick", data: { kind: "scan-tick" }, opts: done },
  );
}

/** Runs one job; exported for tests. `dropped` when its data does not decode. */
export async function handleScanJob(
  queued: Pick<Job, "data">,
  handlers: ScanJobHandlers,
): Promise<"done" | "dropped"> {
  const job = Option.getOrNull(decodeJob(queued.data));

  if (!job) return "dropped";

  if (job.kind === "scan-tick") await handlers.tick();
  else await handlers.scan(job.scanId);

  return "done";
}

/** The worker: up to `global` scans at once across every API instance (`SCAN_CONCURRENCY`). */
export async function startScansWorker(
  redisUrl: string,
  queue: Queue,
  global: number,
  handlers: ScanJobHandlers,
  log: (message: string, cause?: unknown) => void,
  prefix = BULL_PREFIX,
) {
  await queue.setGlobalConcurrency(global);

  const worker = new Worker(
    SCANS_QUEUE,
    async (job: Job) => {
      const result = await handleScanJob(job, handlers);

      if (result === "dropped") log(`scans: dropped job ${job.id ?? "?"} with unreadable data`);
    },
    {
      connection: bullConnection(redisUrl),
      prefix,
      concurrency: global,
      // A scan holds its job for up to an hour; the lease in `vendor_scan` guards it.
      lockDuration: 5 * 60_000,
      maxStalledCount: 1,
    },
  );

  worker.on("failed", (job, cause) => log(`scans: job ${job?.id ?? "?"} failed`, cause));
  worker.on("error", (cause) => log("scans: worker error", cause));

  return worker;
}
