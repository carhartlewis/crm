/**
 * The port for the memory copy queue (ADR 0037, 0062): where copy jobs wait, and the worker
 * that runs them. `memory-copy-bullmq.ts` is the BullMQ adapter; `memory-copy-memory.ts` keeps
 * jobs for a test to run.
 */
import { Context, Effect, Layer, Redacted, type Scope } from "effect";
import { AppConfig } from "../../config.ts";
import type { StoreError } from "../../platform/failures.ts";
import { MemoryBackend } from "./memory-backend.ts";
import type { CopyAgain, MemoryCopyJob } from "./memory-copy.ts";
import { bullmqCopies } from "./memory-copy-bullmq.ts";

export interface MemoryCopiesService {
  /**
   * Queues a copy of the job's memory, after `delayMs`. A job already waiting or running for the
   * memory is left alone; one waiting out a delay runs now, from the start, unless this one waits
   * too.
   */
  readonly enqueue: (job: MemoryCopyJob, delayMs?: number) => Effect.Effect<void, StoreError>;
  /**
   * Runs the queue's jobs with `run` until the scope closes, which lets running jobs finish, and
   * `startup` once in the background.
   */
  readonly work: (
    run: (job: MemoryCopyJob) => Effect.Effect<CopyAgain | null>,
    startup: Effect.Effect<unknown>,
  ) => Effect.Effect<void, StoreError, Scope.Scope>;
}

/** For a server with memory off: nothing to copy, no queue and no worker. */
export const noCopies: MemoryCopiesService = {
  enqueue: () => Effect.void,
  work: () => Effect.void,
};

export class MemoryCopies extends Context.Service<MemoryCopies, MemoryCopiesService>()(
  "@comp/api/memory/MemoryCopies",
) {
  /** BullMQ on the app's Redis while memory is on; `noCopies` while it is off. */
  static readonly layer = Layer.effect(
    MemoryCopies,
    Effect.gen(function* () {
      const { store } = yield* MemoryBackend;

      if (!store) return noCopies;

      const { redisUrl } = yield* AppConfig;

      return yield* bullmqCopies(Redacted.value(redisUrl));
    }),
  );
}
