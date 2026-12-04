import { type Job, Queue, Worker } from "bullmq";
import { Option, Schema } from "effect";
import { BULL_PREFIX, bullConnection } from "../bullmq-connection.ts";
import type { DeliveryKey } from "./hub-store.ts";
import type { HubJobs } from "./hub-core.ts";

/**
 * The hub's BullMQ queue (ADR 0054, spec 8.5), through Bun's native Redis client. Jobs are
 * wake-ups only: BullMQ `attempts` stays 1, and retry state lives in `hub_delivery`.
 *
 * | job         | added by                                   | does                               |
 * | ----------- | ------------------------------------------ | ---------------------------------- |
 * | `dispatch`  | `Hub.wake()` after a commit; every minute  | claims events, plans runs, fans out|
 * | `deliver`   | dispatch, `repair`, a retry                | runs one listener for one subject  |
 * | `repair`    | every minute                               | leases, due rows, reconciles, prune|
 * | `clock`     | every 5 minutes                            | time columns become events         |
 * | `reconcile` | `repair`, the daily pass, the CLI          | rebuilds one listener's output     |
 * | `daily`     | 03:00 UTC                                  | reconciles every daily listener    |
 * | `provision` | `Hub.provision` (a new workspace)          | its system workflows (ADR 0057)    |
 */

/** BullMQ's queue name (no `:` allowed); its keys live under `comp:bull`. */
export const HUB_QUEUE = "hub";

const EVERY_MINUTE_MS = 60_000;
const EVERY_FIVE_MINUTES_MS = 5 * 60_000;

const Data = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("dispatch") }),
  Schema.Struct({
    kind: Schema.Literal("deliver"),
    listener: Schema.String,
    workspaceId: Schema.String,
    subjectKey: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("repair") }),
  Schema.Struct({ kind: Schema.Literal("clock") }),
  Schema.Struct({
    kind: Schema.Literal("reconcile"),
    listener: Schema.String,
    workspaceId: Schema.String,
    daily: Schema.Boolean,
  }),
  Schema.Struct({ kind: Schema.Literal("daily") }),
  Schema.Struct({ kind: Schema.Literal("provision"), workspaceId: Schema.String }),
]);

export type HubJob = typeof Data.Type;

const decodeJob = Schema.decodeUnknownOption(Data);

/** What the worker calls for each job. */
export interface HubJobHandlers {
  readonly dispatch: () => Promise<void>;
  readonly deliver: (key: DeliveryKey) => Promise<void>;
  readonly repair: () => Promise<void>;
  readonly clock: () => Promise<void>;
  readonly reconcile: (listener: string, workspaceId: string, daily: boolean) => Promise<void>;
  readonly daily: () => Promise<void>;
  readonly provision: (workspaceId: string) => Promise<void>;
}

const done = { removeOnComplete: true, removeOnFail: true } as const;

/**
 * A failed `provision` job tries again: a new workspace's checks depend on it, and only the
 * next start's `provisionAll` would make them otherwise.
 */
const PROVISION_ATTEMPTS = 5;
const PROVISION_BACKOFF_MS = 5000;

/** One `provision` job per workspace at a time; dots, as BullMQ refuses most colons. */
export const provisionJobId = (workspaceId: string) => `provision.${workspaceId}`;

/**
 * The `reconcile` job of one listener and workspace, once per version or day. BullMQ refuses a
 * custom job id with a colon unless it has exactly three colon-separated parts, so the four parts
 * are joined with dots.
 */
export const reconcileJobId = (listener: string, workspaceId: string, tag: string) =>
  `reconcile.${listener}.${workspaceId}.${tag}`;

export function createHubQueue(redisUrl: string, prefix = BULL_PREFIX) {
  const queue = new Queue(HUB_QUEUE, { connection: bullConnection(redisUrl), prefix });

  const jobs: HubJobs & {
    /** A workspace's `provision` job: its system workflows (ADR 0057). */
    readonly provision: (workspaceId: string) => Promise<void>;
  } = {
    deliver: async (key, delayMs) => {
      await queue.add(
        "deliver",
        { kind: "deliver", ...key },
        {
          // One waiting job per key beside the one that runs; a later add moves a delayed one to
          // its own time, so a retry's long delay never holds back a new event.
          deduplication: {
            id: `deliver:${key.listener}:${key.workspaceId}:${key.subjectKey}`,
            keepLastIfActive: true,
            replace: true,
          },
          delay: Math.max(0, delayMs),
          ...done,
        },
      );
    },
    reconcile: async (state, daily, tag) => {
      await queue.add(
        "reconcile",
        { kind: "reconcile", listener: state.listener, workspaceId: state.workspaceId, daily },
        { jobId: reconcileJobId(state.listener, state.workspaceId, tag), ...done },
      );
    },
    provision: async (workspaceId) => {
      await queue.add(
        "provision",
        { kind: "provision", workspaceId },
        {
          jobId: provisionJobId(workspaceId),
          attempts: PROVISION_ATTEMPTS,
          backoff: { type: "exponential", delay: PROVISION_BACKOFF_MS },
          ...done,
        },
      );
    },
    wake: async () => {
      await queue.add(
        "dispatch",
        { kind: "dispatch" },
        {
          // At most one waiting dispatch beside the one that runs: an event committed after a
          // claim never waits for the minute scheduler.
          deduplication: { id: "dispatch", keepLastIfActive: true },
          ...done,
        },
      );
    },
  };

  return { queue, jobs };
}

/** The schedulers: dispatch and repair every minute, the clock every 5, the daily pass at 03:00 UTC. */
export async function upsertHubSchedulers(queue: Queue) {
  for (const [kind, every] of [
    ["dispatch", EVERY_MINUTE_MS],
    ["repair", EVERY_MINUTE_MS],
    ["clock", EVERY_FIVE_MINUTES_MS],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one scheduler after another.
    await queue.upsertJobScheduler(kind, { every }, { name: kind, data: { kind }, opts: done });
  }

  await queue.upsertJobScheduler(
    "daily",
    { pattern: "0 3 * * *", tz: "UTC" },
    { name: "daily", data: { kind: "daily" }, opts: done },
  );
}

/** Runs one job; exported for tests. `dropped` when its data does not decode. */
export async function handleHubJob(
  queued: Pick<Job, "data">,
  handlers: HubJobHandlers,
): Promise<"done" | "dropped"> {
  const job = Option.getOrNull(decodeJob(queued.data));

  if (!job) return "dropped";

  switch (job.kind) {
    case "dispatch":
      await handlers.dispatch();
      break;
    case "deliver":
      await handlers.deliver({
        listener: job.listener,
        workspaceId: job.workspaceId,
        subjectKey: job.subjectKey,
      });
      break;
    case "repair":
      await handlers.repair();
      break;
    case "clock":
      await handlers.clock();
      break;
    case "reconcile":
      await handlers.reconcile(job.listener, job.workspaceId, job.daily);
      break;
    case "daily":
      await handlers.daily();
      break;
    case "provision":
      await handlers.provision(job.workspaceId);
      break;
  }

  return "done";
}

/** The worker: up to `global` jobs at once across every API instance (`HUB_CONCURRENCY`). */
export async function startHubWorker(
  redisUrl: string,
  queue: Queue,
  global: number,
  handlers: HubJobHandlers,
  log: (message: string, cause?: unknown) => void,
  prefix = BULL_PREFIX,
) {
  await queue.setGlobalConcurrency(global);

  const worker = new Worker(
    HUB_QUEUE,
    async (job: Job) => {
      const result = await handleHubJob(job, handlers);

      if (result === "dropped") log(`hub: dropped job ${job.id ?? "?"} with unreadable data`);
    },
    { connection: bullConnection(redisUrl), prefix, concurrency: global, maxStalledCount: 3 },
  );

  worker.on("failed", (job, cause) => log(`hub: job ${job?.id ?? "?"} failed`, cause));
  worker.on("error", (cause) => log("hub: worker error", cause));

  return worker;
}
