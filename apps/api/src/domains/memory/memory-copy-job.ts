/**
 * The memory copy's jobs (ADR 0037): queueing a copy after a write, the copy itself, refreshing
 * a workspace's stale copies, and the one-time backfill.
 */
import type { MemoryFact, MemorySubject } from "@comp/memory";
import { Clock, DateTime, Effect } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { BackendStore } from "./memory-backend.ts";
import type { MemoryCache } from "./memory-cache.ts";
import type { MemoryCore } from "./memory-core.ts";
import {
  type CopyAgain,
  copiedRows,
  followUp,
  MIRROR_LIMIT,
  type MemoryCopyJob,
  RACE_DELAY_MS,
} from "./memory-copy.ts";
import {
  allRead,
  BACKFILL_CONCURRENCY,
  BACKFILL_GROUP,
  BACKFILL_KEY,
  BACKFILL_SECONDS,
  BACKFILL_STEP_MS,
  FACT_LIMIT,
  FRESH_SECONDS,
  freshKey,
  GRAPH_SOURCES,
  jobSubject,
  ownerIdOf,
  ownerOf,
  REFRESH_BATCH,
  subjectOfOwner,
} from "./memory-rules.ts";

/** Every fact of a memory, newest first, up to MIRROR_LIMIT: one page after another. */
const allFacts = (
  memory: BackendStore,
  ns: string,
  cursor: string | null = null,
  found: readonly MemoryFact[] = [],
): Effect.Effect<readonly MemoryFact[], StoreError> =>
  Effect.flatMap(memory.listFacts(ns, { cursor, limit: FACT_LIMIT }), (page) => {
    const facts = [...found, ...page.facts];

    return page.nextCursor !== null && facts.length < MIRROR_LIMIT
      ? allFacts(memory, ns, page.nextCursor, facts)
      : Effect.succeed(facts.slice(0, MIRROR_LIMIT));
  });

export function memoryCopyJobs(core: MemoryCore, cache: MemoryCache) {
  const { store, kv, mirror, copies, directory, namespace } = core;

  /** A fresh copy job for a memory. */
  const copyJob = (workspaceId: string, subject: MemorySubject): MemoryCopyJob => ({
    namespace: namespace(workspaceId, subject),
    ...ownerOf(workspaceId, subject),
    follows: 0,
    since: null,
  });

  /** Queues a copy of a memory (ADR 0037). Never fails: a failure is logged. */
  const queueCopy = (workspaceId: string, subject: MemorySubject) =>
    store
      ? copies
          .enqueue(copyJob(workspaceId, subject))
          .pipe(
            Effect.catch((error) =>
              Effect.logWarning("memory: queueing a copy failed", error.cause),
            ),
          )
      : Effect.void;

  /** After a write: the copy is stale, and a copy job follows the write. */
  const afterWrite = (workspaceId: string, subject: MemorySubject) =>
    Effect.andThen(
      cache.markStale(namespace(workspaceId, subject)),
      queueCopy(workspaceId, subject),
    );

  /** Whether a memory's workspace or record still exists. */
  const stillThere = (workspaceId: string, subject: MemorySubject) => {
    switch (subject.type) {
      case "workspace":
        return Effect.map(directory.workspace(workspaceId), (row) => row !== null);
      case "company":
        return Effect.map(directory.company(workspaceId, subject.companyId), (row) => row !== null);
      case "contact":
        return Effect.map(directory.contact(workspaceId, subject.contactId), (row) => row !== null);
      case "deal":
        return Effect.map(directory.deal(workspaceId, subject.dealId), (row) => row !== null);
    }
  };

  /**
   * Replaces a memory's rows with what the store holds. The generation is read before the
   * store, so a write that lands meanwhile is never overwritten by the older read: the job reads
   * again. While a source is still being read, it runs again with backoff.
   */
  const copyOnce = Effect.fnUntraced(function* (
    memory: BackendStore,
    job: MemoryCopyJob,
    subject: MemorySubject,
  ) {
    const owner = ownerOf(job.workspaceId, subject);
    const ns = namespace(job.workspaceId, subject);
    const before = yield* cache.generation(ns);
    const again: CopyAgain = { job, delayMs: RACE_DELAY_MS };

    /** A write since the generation was read. */
    const raced =
      before === null
        ? Effect.succeed(false)
        : Effect.map(cache.generation(ns), (current) => current !== before);

    const [sources, listed] = yield* Effect.all(
      [memory.graph(ns, GRAPH_SOURCES), allFacts(memory, ns)],
      { concurrency: "unbounded" },
    );

    if (yield* raced) return again;

    const pending = yield* mirror.replace(
      owner,
      copiedRows(ownerIdOf(owner), sources, listed),
      yield* DateTime.nowAsDate,
    );

    // A write between the check and the commit: the rows may be older than it.
    if (yield* raced) return again;

    // A note the store doesn't list yet is read again, until the store has it or its grace ends.
    if (!allRead(sources) || pending > 0) return followUp(job, yield* Clock.currentTimeMillis);

    if (before !== null) {
      yield* kv.set(freshKey(ns), "1", FRESH_SECONDS);

      // A write now finds this job running, so its own queue call does nothing: read again
      // rather than keep the fresh mark it may have cleared first.
      if (yield* raced) {
        yield* cache.kvQuietly("marking a copy stale", kv.delete(freshKey(ns)));

        return again;
      }
    }

    return null;
  });

  /**
   * The copy job. Returns the job again, later, while a source is still being read or a write
   * raced it; null when done. Never fails: when the store fails it runs again with backoff, and
   * the copy stays stale.
   */
  const copy = Effect.fn("Memory.copy")(function* (job: MemoryCopyJob) {
    const subject = jobSubject(job);

    if (!store || !subject) return null;

    return yield* copyOnce(store, job, subject).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("memory: copying a memory failed", error.cause);

          // A record deleted since the job was queued can't hold rows: nothing to try again.
          const gone = yield* stillThere(job.workspaceId, subject).pipe(
            Effect.map((found) => !found),
            Effect.orElseSucceed(() => false),
          );

          return gone ? null : followUp(job, yield* Clock.currentTimeMillis);
        }),
      ),
    );
  });

  /** Queues a copy of a memory not copied in the last FRESH_SECONDS or written since. */
  const refreshIfStale = (workspaceId: string, subject: MemorySubject) =>
    store
      ? Effect.flatMap(cache.isFresh(namespace(workspaceId, subject)), (fresh) =>
          fresh ? Effect.void : queueCopy(workspaceId, subject),
        )
      : Effect.void;

  /**
   * Queues up to REFRESH_BATCH stale copies: the workspace's own, unsettled contacts and deals,
   * then its companies. Never fails: a failure is logged.
   */
  const refreshWorkspace = Effect.fnUntraced(
    function* (workspaceId: string) {
      const [companies, unsettled] = yield* Effect.all(
        [directory.companies(workspaceId), mirror.unsettled(workspaceId)],
        { concurrency: "unbounded" },
      );

      // Contacts and deals are not listed: only those whose copy still shows a source processing
      // (its job gave up following it), so their graphs never stay "learning".
      const records = unsettled.flatMap((owner) => {
        const subject = subjectOfOwner(core.prefix, owner);

        return subject?.type === "contact" || subject?.type === "deal" ? [subject] : [];
      });

      const memories: MemorySubject[] = [
        { type: "workspace" },
        ...records,
        ...companies.map((company) => ({ type: "company" as const, companyId: company.id })),
      ];

      const fresh = yield* cache.areFresh(
        memories.map((subject) => namespace(workspaceId, subject)),
      );

      const stale = memories.filter((_, index) => !fresh[index]).slice(0, REFRESH_BATCH);

      yield* Effect.forEach(stale, (subject) => queueCopy(workspaceId, subject), {
        concurrency: "unbounded",
        discard: true,
      });
    },
    Effect.catch((error) =>
      Effect.logWarning("memory: refreshing the workspace's copies failed", error.cause),
    ),
  );

  /** Queues a copy of every memory with no copied source, a few at a time per workspace. */
  const queueUncopied = Effect.fnUntraced(function* () {
    const owners = yield* mirror.uncopied();
    const counts = new Map<string, number>();

    const jobs = owners.flatMap((owner) => {
      const subject = subjectOfOwner(core.prefix, owner);

      if (!subject) return [];

      const index = counts.get(owner.workspaceId) ?? 0;

      counts.set(owner.workspaceId, index + 1);

      return [
        {
          job: copyJob(owner.workspaceId, subject),
          delayMs: Math.floor(index / BACKFILL_GROUP) * BACKFILL_STEP_MS,
        },
      ];
    });

    yield* Effect.forEach(jobs, ({ job, delayMs }) => copies.enqueue(job, delayMs), {
      concurrency: BACKFILL_CONCURRENCY,
      discard: true,
    });

    yield* Effect.logInfo(`memory: backfill queued ${jobs.length} copies`);

    return jobs.length;
  });

  /**
   * Queues a copy of every memory with no copied source, once (the Kv flag). Each workspace's
   * memories start BACKFILL_GROUP at a time, one group every BACKFILL_STEP_MS, so one large
   * workspace doesn't hold up the rest. A failure clears the flag, so the next start tries again.
   */
  const backfill = Effect.fn("Memory.backfill")(function* () {
    if (!store) return 0;

    const first = yield* cache.kvQuietly(
      "starting the backfill",
      kv.increment(BACKFILL_KEY, BACKFILL_SECONDS),
    );

    if (first !== 1) return 0;

    return yield* queueUncopied().pipe(
      Effect.catch((error) =>
        Effect.logWarning("memory: the backfill failed", error.cause).pipe(
          Effect.andThen(cache.kvQuietly("clearing the backfill flag", kv.delete(BACKFILL_KEY))),
          Effect.as(0),
        ),
      ),
    );
  });

  return { queueCopy, afterWrite, copy, refreshIfStale, refreshWorkspace, backfill };
}

export type MemoryCopyJobs = ReturnType<typeof memoryCopyJobs>;
