import { type Job, Queue, Worker } from "bullmq";
import { Clock, Effect, Option, Schema } from "effect";
import { BULL_PREFIX, bullConnection as connection } from "../../../platform/bullmq-connection.ts";
import { storeCall } from "../../../platform/failures.ts";
import type { Runner } from "../../../platform/runtime.ts";

/**
 * The workflow engine's one BullMQ queue (spec 5), through Bun's native Redis client
 * (`createBunRedisClient`). Jobs are wake-ups only: every state change is in Postgres, so a job
 * may run twice or be lost, and the minute schedulers and the reaper pick up what was missed.
 * Dispatch is the hub's (`hub/hub-bullmq.ts`, ADR 0054): it plans event runs and queues their
 * `run` jobs here.
 *
 * | job            | what it does                                                    |
 * | -------------- | --------------------------------------------------------------- |
 * | `schedule-tick`| starts runs of schedule triggers that are due                   |
 * | `run`          | advances one run (`jobId` `run:<runId>:<seq>`)                  |
 * | `reaper`       | lost leases and jobs, stalled steps, old events, runs, previews |
 *
 * Provisioning moved to the hub's queue (ADR 0057), so the checks exist without the agent.
 */

/** BullMQ's queue name (no `:` allowed); its keys live under `comp:bull`. */
export const WORKFLOWS_QUEUE = "workflows";
const PREFIX = BULL_PREFIX;

/** The minute schedulers' repeat. */
const EVERY_MINUTE_MS = 60_000;

const Data = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("schedule-tick") }),
  Schema.Struct({ kind: Schema.Literal("reaper") }),
  Schema.Struct({ kind: Schema.Literal("run"), runId: Schema.String }),
]);

export type WorkflowJob = typeof Data.Type;

const decodeJob = Schema.decodeUnknownOption(Data);

/** What the worker runs for each job; `busy` means the engine queued the run's retry itself. */
export interface WorkflowJobHandlers {
  readonly scheduleTick: () => Effect.Effect<unknown>;
  readonly reap: () => Effect.Effect<unknown>;
  readonly advance: (runId: string) => Effect.Effect<"busy" | "done">;
}

/** The `workflows` queue and its `run` job: a run's next pass, delayed until `at` when given. */
export const makeWorkflowQueue = Effect.fnUntraced(function* (redisUrl: string, prefix = PREFIX) {
  const queue = yield* Effect.acquireRelease(
    Effect.sync(() => new Queue(WORKFLOWS_QUEUE, { connection: connection(redisUrl), prefix })),
    (open) => storeCall("workflows.queue.close", () => open.close()).pipe(Effect.ignore),
  );

  let sequence = 0;

  return {
    queue,
    run: (runId: string, at?: number) => {
      sequence += 1;

      return addRun(queue, runId, at, sequence);
    },
  };
});

/** A new id each time: a run takes many jobs over its life (each settle, each wait). */
const addRun = Effect.fn("WorkflowQueue.run")(function* (
  queue: Queue,
  runId: string,
  at: number | undefined,
  sequence: number,
) {
  const now = yield* Clock.currentTimeMillis;

  yield* storeCall("workflows.queue.run", () =>
    queue.add(
      "run",
      { kind: "run", runId },
      {
        jobId: `run:${runId}:${now.toString(36)}${sequence.toString(36)}`,
        delay: at === undefined ? 0 : Math.max(0, at - now),
        removeOnComplete: true,
        removeOnFail: true,
      },
    ),
  );
});

/**
 * The minute schedulers: the schedule tick and the reaper. Dispatch moved to the hub's queue, so
 * its old scheduler here goes.
 */
export const upsertSchedulers = (queue: Queue) =>
  storeCall("workflows.queue.schedulers", async () => {
    const minute = { every: EVERY_MINUTE_MS };
    const done = { removeOnComplete: true, removeOnFail: true };

    await queue.removeJobScheduler("dispatch");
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
  });

/** Runs one job; exported for tests. `busy` when a run job found no free slot. */
export const handleWorkflowJob = Effect.fnUntraced(function* (
  queued: Pick<Job, "data">,
  handlers: WorkflowJobHandlers,
) {
  const job = Option.getOrNull(decodeJob(queued.data));

  if (!job) return "dropped" as const;

  if (job.kind === "run") return yield* handlers.advance(job.runId);

  if (job.kind === "schedule-tick") yield* handlers.scheduleTick();
  else yield* handlers.reap();

  return "done" as const;
});

/**
 * The worker: up to `global` jobs at once across every API instance (BullMQ's global
 * concurrency). A run whose workflow has no free slot completes its job: the engine keeps one
 * delayed retry job per run, so busy jobs never pile up. Each job runs on the owning layer's
 * `runner`; closing the layer's scope closes the worker, which lets running jobs finish first.
 */
export const startWorkflowWorker = Effect.fnUntraced(function* (
  redisUrl: string,
  queue: Queue,
  global: number,
  handlers: WorkflowJobHandlers,
  runner: Runner,
  prefix = PREFIX,
) {
  yield* storeCall("workflows.queue.concurrency", () => queue.setGlobalConcurrency(global));

  const log = (message: string, cause?: unknown) =>
    runner.fork(message, Effect.logWarning(message, cause));

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const worker = new Worker(
        WORKFLOWS_QUEUE,
        async (job: Job) => {
          const result = await runner.run(handleWorkflowJob(job, handlers));

          if (result === "dropped")
            log(`workflows: dropped job ${job.id ?? "?"} with unreadable data`);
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
    }),
    (worker) => storeCall("workflows.worker.close", () => worker.close()).pipe(Effect.ignore),
  );
});

/**
 * The cut-over (spec 10): empties the old `research` queue, whose jobs research now runs as
 * system workflows. Runs once, with the engine's cut-over.
 */
export const drainResearchQueue = (redisUrl: string, prefix = PREFIX) =>
  storeCall("workflows.queue.drain-research", async () => {
    const old = new Queue("research", { connection: connection(redisUrl), prefix });

    try {
      await old.obliterate({ force: true });
    } finally {
      await old.close();
    }
  });
