import { createBunRedisClient, type Job, Queue, Worker } from "bullmq";
import { RedisClient } from "bun";
import { Option, Schema } from "effect";
import type { EngineJobs } from "./workflow-engine.ts";

/**
 * The workflow engine's one BullMQ queue (spec 5), through Bun's native Redis client
 * (`createBunRedisClient`). Jobs are wake-ups only: every state change is in Postgres, so a job
 * may run twice or be lost, and the minute schedulers and the reaper pick up what was missed.
 *
 * | job            | what it does                                                    |
 * | -------------- | --------------------------------------------------------------- |
 * | `dispatch`     | claims new events and starts their runs                         |
 * | `schedule-tick`| starts runs of schedule triggers that are due                   |
 * | `run`          | advances one run (`jobId` `run:<runId>:<seq>`)                  |
 * | `reaper`       | lost leases and jobs, stalled steps, old events, runs, previews |
 * | `provision`    | system workflows for one workspace (`workspace.created`)        |
 */

/** BullMQ's queue name (no `:` allowed); its keys live under `comp:bull`. */
export const WORKFLOWS_QUEUE = "workflows";
const PREFIX = "comp:bull";

/** The minute schedulers' repeat. */
const EVERY_MINUTE_MS = 60_000;

/** A failed provision job tries again: a new workspace's research depends on it. */
const PROVISION_ATTEMPTS = 5;
const PROVISION_BACKOFF_MS = 5000;

const Data = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("dispatch") }),
  Schema.Struct({ kind: Schema.Literal("schedule-tick") }),
  Schema.Struct({ kind: Schema.Literal("reaper") }),
  Schema.Struct({ kind: Schema.Literal("run"), runId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("provision"), workspaceId: Schema.String }),
]);

export type WorkflowJob = typeof Data.Type;

const decodeJob = Schema.decodeUnknownOption(Data);

/** What the worker calls for each job; `busy` means the engine queued the run's retry itself. */
export interface WorkflowJobHandlers {
  readonly dispatch: () => Promise<void>;
  readonly scheduleTick: () => Promise<void>;
  readonly reap: () => Promise<void>;
  readonly advance: (runId: string) => Promise<"busy" | "done">;
  readonly provision: (workspaceId: string) => Promise<void>;
}

/** A Bun Redis connection for BullMQ; BullMQ duplicates it for the worker's blocking reads. */
const connection = (redisUrl: string) => createBunRedisClient(new RedisClient(redisUrl));

export function createWorkflowQueue(redisUrl: string, prefix = PREFIX) {
  const queue = new Queue(WORKFLOWS_QUEUE, { connection: connection(redisUrl), prefix });
  let sequence = 0;

  const jobs: EngineJobs & { readonly provision: (workspaceId: string) => Promise<void> } = {
    run: async (runId, at) => {
      sequence += 1;

      // A new id each time: a run takes many jobs over its life (each settle, each wait).
      await queue.add(
        "run",
        { kind: "run", runId },
        {
          jobId: `run:${runId}:${Date.now().toString(36)}${sequence.toString(36)}`,
          delay: at === undefined ? 0 : Math.max(0, at - Date.now()),
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    },
    wake: async () => {
      await queue.add(
        "dispatch",
        { kind: "dispatch" },
        {
          // At most one waiting dispatch beside the one that runs: a wake while a dispatch runs
          // queues one more, so an event committed after its claim never waits for the minute
          // scheduler.
          deduplication: { id: "dispatch", keepLastIfActive: true },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    },
    provision: async (workspaceId) => {
      await queue.add(
        "provision",
        { kind: "provision", workspaceId },
        {
          jobId: `provision-${workspaceId}`,
          attempts: PROVISION_ATTEMPTS,
          backoff: { type: "exponential", delay: PROVISION_BACKOFF_MS },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    },
  };

  return { queue, jobs };
}

/** The minute schedulers: dispatch (the recovery path for `wake()`), the schedule tick, the reaper. */
export async function upsertSchedulers(queue: Queue) {
  const minute = { every: EVERY_MINUTE_MS };
  const done = { removeOnComplete: true, removeOnFail: true };

  await queue.upsertJobScheduler("dispatch", minute, {
    name: "dispatch",
    data: { kind: "dispatch" },
    opts: done,
  });
  await queue.upsertJobScheduler("schedule-tick", minute, {
    name: "schedule-tick",
    data: { kind: "schedule-tick" },
    opts: done,
  });
  await queue.upsertJobScheduler("reaper", minute, {
    name: "reaper",
    data: { kind: "reaper" },
    opts: done,
  });
}

/** Runs one job; exported for tests. `busy` when a run job found no free slot. */
export async function handleWorkflowJob(
  queued: Pick<Job, "data">,
  handlers: WorkflowJobHandlers,
): Promise<"busy" | "done" | "dropped"> {
  const job = Option.getOrNull(decodeJob(queued.data));

  if (!job) return "dropped";

  if (job.kind === "run") return handlers.advance(job.runId);

  if (job.kind === "dispatch") await handlers.dispatch();
  else if (job.kind === "schedule-tick") await handlers.scheduleTick();
  else if (job.kind === "reaper") await handlers.reap();
  else await handlers.provision(job.workspaceId);

  return "done";
}

/**
 * The worker: up to `global` jobs at once across every API instance (BullMQ's global
 * concurrency). A run whose workflow has no free slot completes its job: the engine keeps one
 * delayed retry job per run, so busy jobs never pile up.
 */
export async function startWorkflowWorker(
  redisUrl: string,
  queue: Queue,
  global: number,
  handlers: WorkflowJobHandlers,
  log: (message: string, cause?: unknown) => void,
  prefix = PREFIX,
) {
  await queue.setGlobalConcurrency(global);

  const worker = new Worker(
    WORKFLOWS_QUEUE,
    async (job: Job) => {
      const result = await handleWorkflowJob(job, handlers);

      if (result === "dropped") log(`workflows: dropped job ${job.id ?? "?"} with unreadable data`);
    },
    {
      connection: connection(redisUrl),
      prefix,
      concurrency: global,
      // A code step can run for minutes; BullMQ renews the lock while the job works.
      maxStalledCount: 3,
    },
  );

  worker.on("failed", (job, cause) => log(`workflows: job ${job?.id ?? "?"} failed`, cause));
  worker.on("error", (cause) => log("workflows: worker error", cause));

  return worker;
}

/**
 * The cut-over (spec 10): empties the old `research` queue, whose jobs research now runs as
 * system workflows. Runs once, with the engine's cut-over.
 */
export async function drainResearchQueue(redisUrl: string, prefix = PREFIX) {
  const old = new Queue("research", { connection: connection(redisUrl), prefix });

  try {
    await old.obliterate({ force: true });
  } finally {
    await old.close();
  }
}
