import { Schema } from "effect";

/**
 * The memory copy (ADR 0037): each memory's sources and facts in `memory_source` and
 * `memory_fact`, which Electric syncs to the web app. Supermemory has no webhooks, so the `Memory`
 * service queues a copy job after each write (`memory-copy-bullmq.ts`), and the job runs again
 * while a source is still being read.
 */

export const MemoryCopyJob = Schema.Struct({
  /** The memory's store namespace; also the job id, so a burst of writes makes one job. */
  namespace: Schema.String,
  workspaceId: Schema.String,
  /** The record the memory is about: at most one is set, none for the workspace's own memory. */
  companyId: Schema.NullOr(Schema.String),
  contactId: Schema.NullOr(Schema.String),
  dealId: Schema.NullOr(Schema.String),
  /** Runs in a row that found a source still processing (or the store down). */
  follows: Schema.Number,
  /** When the first of those runs was (ms); null before. */
  since: Schema.NullOr(Schema.Number),
});

export type MemoryCopyJob = typeof MemoryCopyJob.Type;

/** A job's data as BullMQ stored it; none when it is not a copy job. */
export const parseCopyJob = Schema.decodeUnknownOption(MemoryCopyJob);

/** The job again later, with its new state. */
export interface CopyAgain {
  readonly job: MemoryCopyJob;
  readonly delayMs: number;
}

/** Waits between runs while a source is processing: 4 s, 8 s, 15 s, then every 30 s. */
export const FOLLOW_DELAYS_MS = [4000, 8000, 15_000, 30_000] as const;

/** A memory is followed this long; a source still processing after it waits for the next write. */
export const FOLLOW_FOR_MS = 10 * 60 * 1000;

/** A write landed while the job read the store: it reads again this soon. */
export const RACE_DELAY_MS = 1000;

/** Copy jobs that run at once across the API (BullMQ's global concurrency). */
export const COPY_CONCURRENCY = 8;

/** The next run while the memory is still settling, or null once it has been followed long enough. */
export function followUp(job: MemoryCopyJob, now: number): CopyAgain | null {
  const since = job.since ?? now;

  if (now - since >= FOLLOW_FOR_MS) return null;

  const delayMs = FOLLOW_DELAYS_MS[Math.min(job.follows, FOLLOW_DELAYS_MS.length - 1)] ?? 30_000;

  return { job: { ...job, follows: job.follows + 1, since }, delayMs };
}

export interface MemoryCopyQueue {
  /**
   * Queues a copy of the job's memory, after `delayMs`. A job already waiting or running for the
   * memory is left alone; one waiting out a delay runs now, from the start, unless this one waits
   * too.
   */
  enqueue(job: MemoryCopyJob, delayMs?: number): Promise<void>;
}

/** For a server with memory off: nothing to copy. */
export const noCopies: MemoryCopyQueue = { enqueue: async () => {} };
