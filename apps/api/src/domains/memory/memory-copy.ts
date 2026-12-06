import { copiedSourceId, type MemoryFactRow, type MemoryRows } from "@comp/core/memory";
import type { GraphSource, MemoryFact } from "@comp/memory";
import { Schema } from "effect";

/**
 * The memory copy (ADR 0037): each memory's sources and facts in `memory_source` and
 * `memory_fact`, which Electric syncs to the web app. Supermemory has no webhooks, so the `Memory`
 * service queues a copy job after each write (`MemoryCopies`), and the job runs again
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

/** Most facts copied per memory. */
export const MIRROR_LIMIT = 500;

/** The store's graph read as copied rows: the shared builder's rows, with copied source ids. */
function graphRows(ownerId: string, sources: readonly GraphSource[]): MemoryRows {
  const idOf = (sourceId: string) => copiedSourceId(ownerId, sourceId);

  return {
    sources: sources.map((source) => ({
      id: idOf(source.sourceId),
      kind: source.kind,
      title: source.title,
      summary: source.summary,
      status: source.status,
      createdAt: source.createdAt,
      updatedAt: source.updatedAt,
    })),
    facts: sources.flatMap((source) =>
      source.facts.map((fact) => ({
        id: fact.id,
        sourceId: idOf(source.sourceId),
        text: fact.text,
        isStatic: fact.isStatic,
        isLatest: fact.isLatest,
        isForgotten: fact.isForgotten,
        version: fact.version,
        createdAt: fact.createdAt,
        updatedAt: fact.updatedAt,
      })),
    ),
  };
}

/**
 * One memory's rows for the copy: the graph's sources and their facts, plus current facts of
 * older sources, with no source. Newest first, up to MIRROR_LIMIT facts. Source ids get the
 * owner's id in front (`copiedSourceId`), as their rows are keyed.
 */
export function copiedRows(
  ownerId: string,
  sources: readonly GraphSource[],
  listed: readonly MemoryFact[],
): MemoryRows {
  const drawn = graphRows(ownerId, sources);
  const seen = new Set(drawn.facts.map((fact) => fact.id));

  const loose = listed.flatMap((fact): MemoryFactRow[] =>
    seen.has(fact.id)
      ? []
      : [
          {
            id: fact.id,
            sourceId: null,
            text: fact.text,
            isStatic: fact.isStatic,
            isLatest: fact.isLatest,
            isForgotten: false,
            version: fact.version,
            createdAt: fact.createdAt,
            updatedAt: fact.createdAt,
          },
        ],
  );

  return {
    sources: drawn.sources,
    facts: [...drawn.facts, ...loose]
      .toSorted((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, MIRROR_LIMIT),
  };
}
