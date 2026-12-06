/**
 * What members do with memory (ADR 0014): read and search it, open and delete sources, add notes,
 * forget facts, research a website, and refresh the copy ⌘K searches.
 */
import { Invalid, NotFound, UpstreamUnavailable } from "@comp/core/api";
import { copiedSourceId, isNoteSourceId, memoryNoteError } from "@comp/core/memory";
import { DateTime, Effect } from "effect";
import { dieOnStoreError, type StoreError } from "../../platform/failures.ts";
import type { Actor } from "../companies/companies.ts";
import type { BackendStore } from "./memory-backend.ts";
import { loadKnowledge, type MemoryCache } from "./memory-cache.ts";
import type { MemoryCopyJobs } from "./memory-copy-job.ts";
import type { MemoryCore } from "./memory-core.ts";
import {
  memoryOff,
  NO_KNOWLEDGE,
  noWorkspace,
  oneRecord,
  ownerIdOf,
  ownerOf,
  recordNotFound,
  subjectOf,
  type Target,
  unavailable,
  wellFormed,
} from "./memory-rules.ts";
import type { MemoryWrites } from "./memory-writes.ts";

export function memberMethods(
  core: MemoryCore,
  cache: MemoryCache,
  jobs: MemoryCopyJobs,
  writes: MemoryWrites,
) {
  const { store, directory, mirror, namespace, background } = core;

  /** The membership check every call starts with. */
  const member = Effect.fnUntraced(function* (actor: Actor) {
    const workspaceId = actor.activeWorkspaceId;

    if (!workspaceId || !(yield* directory.isMember(workspaceId, actor.userId))) {
      return yield* noWorkspace();
    }

    return workspaceId;
  });

  /** A store call; failures are logged and become `UpstreamUnavailable`. */
  const stored = <A>(
    label: string,
    work: (memory: BackendStore) => Effect.Effect<A, StoreError>,
  ) =>
    store
      ? work(store).pipe(
          Effect.tapError((error) => Effect.logWarning(`memory: ${label} failed`, error.cause)),
          Effect.mapError(unavailable),
        )
      : Effect.fail(memoryOff());

  /**
   * Checks the record a target names is in the workspace (the workspace's own memory is not
   * looked up); its namespace and subject.
   */
  const target = Effect.fnUntraced(function* (workspaceId: string, input: Target) {
    const subject = subjectOf(input);

    if (!subject) return yield* oneRecord();

    const ns = namespace(workspaceId, subject);

    if (subject.type === "workspace") return { ns, subject };

    if (!wellFormed(subject) || !(yield* writes.describe(workspaceId, subject))) {
      return yield* recordNotFound(subject);
    }

    return { ns, subject };
  });

  const knowledge = Effect.fn("Memory.knowledge")(function* (actor: Actor, input: Target) {
    const workspaceId = yield* member(actor);
    const { ns, subject } = yield* target(workspaceId, input);

    // A look at a memory refreshes its copy when that is stale.
    yield* background(
      "memory: refreshing a copy failed",
      jobs.refreshIfStale(workspaceId, subject),
    );

    if (!store) return NO_KNOWLEDGE;

    return yield* stored("read", (memory) => cache.cachedKnowledge(ns, loadKnowledge(memory, ns)));
  }, dieOnStoreError);

  const source = Effect.fn("Memory.source")(function* (
    actor: Actor,
    input: Target & { id: string },
  ) {
    const workspaceId = yield* member(actor);
    const { ns } = yield* target(workspaceId, input);
    const found = yield* stored("source", (memory) => memory.getSource(ns, input.id));

    if (!found) return yield* new NotFound({ message: "Source not found" });

    return {
      id: found.sourceId,
      kind: found.kind,
      title: found.title,
      status: found.status,
      content: found.content,
      createdAt: found.createdAt,
      updatedAt: found.updatedAt,
    };
  }, dieOnStoreError);

  const deleteSource = Effect.fn("Memory.deleteSource")(function* (
    actor: Actor,
    input: Target & { id: string },
  ) {
    const workspaceId = yield* member(actor);
    const { subject } = yield* target(workspaceId, input);

    yield* stored("delete source", (memory) =>
      writes.deleteSource(memory, workspaceId, subject, input.id),
    );
  }, dieOnStoreError);

  const search = Effect.fn("Memory.search")(function* (
    actor: Actor,
    input: Target & { q: string },
  ) {
    const workspaceId = yield* member(actor);
    const { ns } = yield* target(workspaceId, input);
    const query = input.q.trim().slice(0, 500);

    if (!query || !store) return [];

    const hits = yield* stored("search", (memory) =>
      memory.search(ns, { query, limit: 12, threshold: 0.3 }),
    );

    return hits.map((hit) => ({ id: hit.factId, text: hit.text, sourceId: hit.sourceId }));
  }, dieOnStoreError);

  const addNote = Effect.fn("Memory.addNote")(function* (
    actor: Actor,
    input: Target & { id: string; text: string },
  ) {
    const workspaceId = yield* member(actor);
    const text = input.text.trim();
    const problem = memoryNoteError(text);

    if (problem) return yield* new Invalid({ message: problem });

    if (!isNoteSourceId(input.id)) {
      return yield* new Invalid({ message: "A note id is note- and a UUID." });
    }

    const { ns, subject } = yield* target(workspaceId, input);

    if (!store) return yield* memoryOff();

    const author = yield* directory.userName(actor.userId);
    const title = `Note from ${author ?? "a member"}`;
    const owner = ownerOf(workspaceId, subject);
    const rowId = copiedSourceId(ownerIdOf(owner), input.id);
    const at = yield* DateTime.nowAsDate;

    // A new generation first: a copy that read the store before this note can't drop its row.
    yield* cache.markStale(ns);

    // The store write starts with the commit, not after the request goes on: an interrupted
    // request can't leave a row that nothing writes or copies.
    const txid = yield* mirror
      .addPending(
        owner,
        {
          id: rowId,
          kind: "member_note",
          title,
          summary: null,
          status: "processing",
          createdAt: at.toISOString(),
          updatedAt: at.toISOString(),
        },
        at,
      )
      .pipe(
        Effect.tap((added) =>
          added === null
            ? Effect.void
            : background(
                "memory: saving a note failed",
                writes.saveNote(store, workspaceId, subject, {
                  sourceId: input.id,
                  rowId,
                  title,
                  text,
                }),
              ),
        ),
        Effect.uninterruptible,
        Effect.tapError((error) => Effect.logWarning("memory: adding a note failed", error.cause)),
        Effect.mapError(unavailable),
      );

    if (txid === null) return yield* new Invalid({ message: "This note was already added." });

    return { txid };
  }, dieOnStoreError);

  const research = Effect.fn("Memory.research")(function* (actor: Actor, input: Target) {
    const workspaceId = yield* member(actor);
    const { subject } = yield* target(workspaceId, input);

    // Only a workspace or a company has a website to read.
    if (subject.type === "contact" || subject.type === "deal") {
      return yield* new Invalid({ message: "Only companies have a website to read." });
    }

    if (!store) return yield* memoryOff();

    if (!core.research) {
      return yield* new UpstreamUnavailable({
        message: "Website research isn't set up on this server (CONTEXT_DEV_API_KEY).",
      });
    }

    // context.dev can take half a minute on a cold domain; the page shows the source when it
    // lands.
    yield* background(
      "memory: research failed",
      subject.type === "company"
        ? writes.researchCompany(workspaceId, subject.companyId)
        : writes.researchWorkspace(workspaceId),
    );
  }, dieOnStoreError);

  const forget = Effect.fn("Memory.forget")(function* (
    actor: Actor,
    input: Target & { factId: string },
  ) {
    const workspaceId = yield* member(actor);
    const { subject } = yield* target(workspaceId, input);

    yield* stored("forget", (memory) =>
      writes.forgetFacts(memory, workspaceId, subject, [input.factId]),
    );
  }, dieOnStoreError);

  const refresh = Effect.fn("Memory.refresh")(function* (actor: Actor) {
    const workspaceId = yield* member(actor);

    if (!store) return;

    yield* background("memory: refreshing copies failed", jobs.refreshWorkspace(workspaceId));
  }, dieOnStoreError);

  return { knowledge, source, deleteSource, search, addNote, research, forget, refresh };
}
