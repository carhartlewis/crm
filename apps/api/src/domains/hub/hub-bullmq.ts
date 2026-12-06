import { type Job, Queue, Worker } from "bullmq";
import { Effect, Option, Schema, type Scope } from "effect";
import { BULL_PREFIX, bullConnection } from "../../platform/bullmq-connection.ts";
import { releaseCall, storeCall } from "../../platform/failures.ts";
import type { Runner } from "../../platform/runtime.ts";
import type { HubQueueService } from "./hub-queue.ts";
import type { DeliveryKey } from "./hub-store.ts";

/**
 * The hub's BullMQ queue (ADR 0054, spec 8.5), through Bun's native Redis client. Jobs are
 * wake-ups only: BullMQ `attempts` stays 1, and retry state lives in `hub_delivery`. Every call
 * is one named effect (ADR 0062); the worker runs each job through the hub's runner.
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

/** What the worker runs for each job. */
export interface HubJobHandlers {
  readonly dispatch: () => Effect.Effect<unknown, unknown>;
  readonly deliver: (key: DeliveryKey) => Effect.Effect<unknown, unknown>;
  readonly repair: () => Effect.Effect<unknown, unknown>;
  readonly clock: () => Effect.Effect<unknown, unknown>;
  readonly reconcile: (
    listener: string,
    workspaceId: string,
    daily: boolean,
  ) => Effect.Effect<unknown, unknown>;
  readonly daily: () => Effect.Effect<unknown, unknown>;
  readonly provision: (workspaceId: string) => Effect.Effect<unknown, unknown>;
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

/** The queue's producer calls, each one named effect. */
export type HubQueueJobs = Omit<HubQueueService, "run">;

/** The queue and its producer calls; the caller closes the queue. */
export function createHubQueue(redisUrl: string, prefix = BULL_PREFIX) {
  const queue = new Queue(HUB_QUEUE, { connection: bullConnection(redisUrl), prefix });

  /** One add as a named effect; callers only need to know the job was queued. */
  const add = (operation: string, ...job: Parameters<Queue["add"]>) =>
    storeCall(operation, async () => {
      await queue.add(...job);
    });

  const jobs: HubQueueJobs = {
    deliver: (key, delayMs) =>
      add(
        "hub.queue.deliver",
        "deliver",
        { kind: "deliver", ...key },
        {
          // One waiting job per key beside the one that runs; a later add moves a delayed one
          // to its own time, so a retry's long delay never holds back a new event.
          deduplication: {
            id: `deliver:${key.listener}:${key.workspaceId}:${key.subjectKey}`,
            keepLastIfActive: true,
            replace: true,
          },
          delay: Math.max(0, delayMs),
          ...done,
        },
      ),
    reconcile: (state, daily, tag) =>
      add(
        "hub.queue.reconcile",
        "reconcile",
        { kind: "reconcile", listener: state.listener, workspaceId: state.workspaceId, daily },
        { jobId: reconcileJobId(state.listener, state.workspaceId, tag), ...done },
      ),
    provision: (workspaceId) =>
      add(
        "hub.queue.provision",
        "provision",
        { kind: "provision", workspaceId },
        {
          jobId: provisionJobId(workspaceId),
          attempts: PROVISION_ATTEMPTS,
          backoff: { type: "exponential", delay: PROVISION_BACKOFF_MS },
          ...done,
        },
      ),
    wake: () =>
      add(
        "hub.queue.wake",
        "dispatch",
        { kind: "dispatch" },
        {
          // At most one waiting dispatch beside the one that runs: an event committed after a
          // claim never waits for the minute scheduler.
          deduplication: { id: "dispatch", keepLastIfActive: true },
          ...done,
        },
      ),
  };

  return { queue, jobs };
}

/** The queue for the calling scope: closed when the scope closes. */
export const acquireHubQueue = (redisUrl: string, prefix = BULL_PREFIX) =>
  Effect.acquireRelease(
    Effect.sync(() => createHubQueue(redisUrl, prefix)),
    ({ queue }) => releaseCall("hub.queue.close", () => queue.close()),
  );

/** The producer calls of a queue open for the calling scope. */
export const openHubQueue = (redisUrl: string): Effect.Effect<HubQueueJobs, never, Scope.Scope> =>
  Effect.map(acquireHubQueue(redisUrl), ({ jobs }) => jobs);

/** The schedulers: dispatch and repair every minute, the clock every 5, the daily pass at 03:00 UTC. */
export const upsertHubSchedulers = (queue: Queue) =>
  storeCall("hub.queue.schedulers", async () => {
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
  });

/** Runs one job; exported for tests. `dropped` when its data does not decode. */
export const handleHubJob = Effect.fnUntraced(function* (
  queued: Pick<Job, "data">,
  handlers: HubJobHandlers,
) {
  const job = Option.getOrNull(decodeJob(queued.data));

  if (!job) return "dropped" as const;

  switch (job.kind) {
    case "dispatch":
      yield* handlers.dispatch();
      break;
    case "deliver":
      yield* handlers.deliver({
        listener: job.listener,
        workspaceId: job.workspaceId,
        subjectKey: job.subjectKey,
      });
      break;
    case "repair":
      yield* handlers.repair();
      break;
    case "clock":
      yield* handlers.clock();
      break;
    case "reconcile":
      yield* handlers.reconcile(job.listener, job.workspaceId, job.daily);
      break;
    case "daily":
      yield* handlers.daily();
      break;
    case "provision":
      yield* handlers.provision(job.workspaceId);
      break;
  }

  return "done" as const;
});

/** What the worker is built from. */
export interface HubWorkerOptions {
  readonly redisUrl: string;
  readonly queue: Queue;
  /** Jobs at once across every API instance (`HUB_CONCURRENCY`). */
  readonly concurrency: number;
  readonly handlers: HubJobHandlers;
  /** Runs each job in the owning layer's context. */
  readonly runner: Runner;
  readonly prefix?: string;
}

/** The worker for the calling scope; closing it lets running jobs finish first. */
export const startHubWorker = (options: HubWorkerOptions) => {
  const { redisUrl, queue, concurrency, handlers, runner, prefix = BULL_PREFIX } = options;

  const warn = (message: string, cause?: unknown) =>
    runner.fork(message, Effect.logWarning(message, cause));

  return Effect.acquireRelease(
    storeCall("hub.worker.start", async () => {
      await queue.setGlobalConcurrency(concurrency);

      const worker = new Worker(
        HUB_QUEUE,
        async (job: Job) => {
          const result = await runner.run(handleHubJob(job, handlers));

          if (result === "dropped") warn(`hub: dropped job ${job.id ?? "?"} with unreadable data`);
        },
        { connection: bullConnection(redisUrl), prefix, concurrency, maxStalledCount: 3 },
      );

      worker.on("failed", (job, cause) => warn(`hub: job ${job?.id ?? "?"} failed`, cause));
      worker.on("error", (cause) => warn("hub: worker error", cause));

      return worker;
    }),
    (worker) => releaseCall("hub.worker.close", () => worker.close()),
  );
};
