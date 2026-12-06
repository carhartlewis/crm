/**
 * Memory's writes to the store: sources, forgotten facts and deleted sources, website research,
 * and a member's note behind its optimistic row. Each marks its memory's copy stale and queues
 * a copy, even when the write failed halfway.
 */
import { copiedSourceId, RESEARCH_SOURCE } from "@comp/core/memory";
import { isCompanyId } from "@comp/core/company";
import { brandingText, type MemorySource, type MemorySubject, researchText } from "@comp/memory";
import { DateTime, Effect } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { BackendStore } from "./memory-backend.ts";
import type { MemoryCache } from "./memory-cache.ts";
import {
  BRANDING_SOURCE,
  companyContext,
  contactContext,
  dealContext,
  workspaceContext,
} from "./memory-contexts.ts";
import type { MemoryCopyJobs } from "./memory-copy-job.ts";
import type { MemoryCore } from "./memory-core.ts";
import { ownerIdOf, ownerOf } from "./memory-rules.ts";

/** Describes the namespace with the source's brief, then writes the source. */
export const put = (memory: BackendStore, ns: string, source: MemorySource) =>
  Effect.andThen(
    memory.describeNamespace(ns, source.supportingContext),
    memory.putSource(ns, source),
  );

type About = { readonly title: string; readonly context: string } | null;

export function memoryWrites(core: MemoryCore, cache: MemoryCache, jobs: MemoryCopyJobs) {
  const { store, directory, mirror, namespace } = core;
  const researching = new Set<string>();

  /**
   * Who a subject is: its name, and the brief the store reads its sources with. Null when the
   * record isn't in the workspace.
   */
  const describe = Effect.fnUntraced(function* (
    workspaceId: string,
    subject: MemorySubject,
  ): Effect.fn.Return<About, StoreError> {
    const workspace = yield* directory.workspace(workspaceId);

    switch (subject.type) {
      case "workspace":
        return workspace
          ? { title: workspace.name, context: workspaceContext(workspace) }
          : { title: "Workspace", context: "" };
      case "company": {
        const company = yield* directory.company(workspaceId, subject.companyId);

        return company && { title: company.name, context: companyContext(workspace, company) };
      }

      case "contact": {
        const contact = yield* directory.contact(workspaceId, subject.contactId);

        return contact && { title: contact.name, context: contactContext(workspace, contact) };
      }

      case "deal": {
        const deal = yield* directory.deal(workspaceId, subject.dealId);

        return deal && { title: deal.name, context: dealContext(workspace, deal) };
      }
    }
  });

  /** Writes a source, then marks its memory's copy stale, even when the write failed halfway. */
  const write = (
    memory: BackendStore,
    workspaceId: string,
    subject: MemorySubject,
    source: MemorySource,
  ) =>
    put(memory, namespace(workspaceId, subject), source).pipe(
      Effect.ensuring(jobs.afterWrite(workspaceId, subject)),
    );

  /**
   * Forgets facts and flags them in the copy at once, then marks the memory stale and queues a
   * copy, even when one step failed.
   */
  const forgetFacts = (
    memory: BackendStore,
    workspaceId: string,
    subject: MemorySubject,
    factIds: readonly string[],
  ) =>
    memory
      .forgetFacts(namespace(workspaceId, subject), factIds)
      .pipe(
        Effect.andThen(mirror.forget(ownerOf(workspaceId, subject), factIds)),
        Effect.ensuring(jobs.afterWrite(workspaceId, subject)),
      );

  /** Deletes a source and drops its rows from the copy at once, then as `forgetFacts`. */
  const deleteSource = (
    memory: BackendStore,
    workspaceId: string,
    subject: MemorySubject,
    sourceId: string,
  ) =>
    memory
      .deleteSource(namespace(workspaceId, subject), sourceId)
      .pipe(
        Effect.andThen(
          mirror.removeSource(
            workspaceId,
            copiedSourceId(ownerIdOf(ownerOf(workspaceId, subject)), sourceId),
          ),
        ),
        Effect.ensuring(jobs.afterWrite(workspaceId, subject)),
      );

  /** Reads the website and writes its branding and research sources. */
  const researchInto = Effect.fnUntraced(function* (
    memory: BackendStore,
    research: NonNullable<MemoryCore["research"]>,
    workspaceId: string,
    subject: MemorySubject,
    website: string,
    supportingContext: string,
  ) {
    const ns = namespace(workspaceId, subject);
    const found = yield* research(website);
    const content = found && researchText(found, yield* DateTime.nowAsDate);

    if (!found || !content) {
      yield* Effect.logInfo(`memory: no research found for ${website}`);

      return;
    }

    const shared = { workspaceId, kind: "website_research" as const, supportingContext };
    const branding = brandingText(found);

    yield* Effect.gen(function* () {
      yield* memory.describeNamespace(ns, supportingContext);

      if (branding) {
        yield* memory.putSource(ns, {
          ...shared,
          sourceId: BRANDING_SOURCE,
          title: `Branding: ${found.domain}`,
          content: branding,
        });
      }

      yield* memory.putSource(ns, {
        ...shared,
        sourceId: RESEARCH_SOURCE,
        title: `Website research: ${found.domain}`,
        content,
      });
    }).pipe(Effect.ensuring(jobs.afterWrite(workspaceId, subject)));
  });

  /** Writes the website research for a subject, once at a time per namespace. */
  const runResearch = (
    workspaceId: string,
    subject: MemorySubject,
    website: string | null,
    supportingContext: string,
  ) => {
    const { research } = core;

    if (!store || !research || !website) return Effect.void;

    const ns = namespace(workspaceId, subject);

    return Effect.suspend(() =>
      researching.has(ns)
        ? Effect.void
        : Effect.acquireUseRelease(
            Effect.sync(() => researching.add(ns)),
            () =>
              researchInto(store, research, workspaceId, subject, website, supportingContext).pipe(
                Effect.catch((error) =>
                  Effect.logWarning(`memory: research for ${website} failed`, error.cause),
                ),
              ),
            () => Effect.sync(() => researching.delete(ns)),
          ),
    );
  };

  const researchWorkspace = Effect.fn("Memory.researchWorkspace")(
    function* (workspaceId: string) {
      const workspace = yield* directory.workspace(workspaceId);

      if (workspace) {
        yield* runResearch(
          workspaceId,
          { type: "workspace" },
          workspace.website,
          workspaceContext(workspace),
        );
      }
    },
    Effect.catch((error) => Effect.logWarning("memory: workspace research failed", error.cause)),
  );

  const researchCompany = Effect.fn("Memory.researchCompany")(
    function* (workspaceId: string, companyId: string) {
      const [workspace, company] = yield* Effect.all(
        [directory.workspace(workspaceId), directory.company(workspaceId, companyId)],
        { concurrency: "unbounded" },
      );

      if (company?.domain) {
        yield* runResearch(
          workspaceId,
          { type: "company", companyId },
          company.domain,
          companyContext(workspace, company),
        );
      }
    },
    Effect.catch((error) => Effect.logWarning("memory: company research failed", error.cause)),
  );

  // The company's copied rows go with it (foreign key cascade), so no copy is queued.
  const companyRemoved = Effect.fn("Memory.companyRemoved")(
    function* (workspaceId: string, companyId: string) {
      if (!store || !isCompanyId(companyId)) return;

      const ns = namespace(workspaceId, { type: "company", companyId });

      yield* store.deleteNamespace(ns);
      yield* cache.markStale(ns);
    },
    Effect.catch((error) =>
      Effect.logWarning("memory: deleting a company's memory failed", error.cause),
    ),
  );

  /** What the agent remembers, under an id made here. Members' notes go through `saveNote`. */
  const writeNote = Effect.fnUntraced(function* (
    memory: BackendStore,
    workspaceId: string,
    subject: MemorySubject,
    input: { text: string; kind: "agent_fact" | "email"; title: string },
  ) {
    const about = yield* describe(workspaceId, subject);

    yield* write(memory, workspaceId, subject, {
      sourceId: `${input.kind}-${crypto.randomUUID()}`,
      workspaceId,
      kind: input.kind,
      title: input.title,
      content: input.text,
      supportingContext: about?.context ?? "",
    });
  });

  /**
   * Writes a member's note, which the copy already shows (`addPending`), to the store: off the
   * request path. A failed write drops the row, so the graph matches the store. A copy follows
   * either way.
   */
  const saveNote = (
    memory: BackendStore,
    workspaceId: string,
    subject: MemorySubject,
    note: { sourceId: string; rowId: string; title: string; text: string },
  ) =>
    describe(workspaceId, subject).pipe(
      Effect.flatMap((about) =>
        put(memory, namespace(workspaceId, subject), {
          sourceId: note.sourceId,
          workspaceId,
          kind: "member_note",
          title: note.title,
          content: note.text,
          supportingContext: about?.context ?? "",
        }),
      ),
      Effect.catch((error) =>
        Effect.logWarning("memory: saving a note failed", error.cause).pipe(
          Effect.andThen(mirror.removeSource(workspaceId, note.rowId)),
          Effect.catch((dropped) =>
            Effect.logWarning("memory: dropping a failed note failed", dropped.cause),
          ),
        ),
      ),
      Effect.ensuring(jobs.afterWrite(workspaceId, subject)),
    );

  return {
    describe,
    write,
    forgetFacts,
    deleteSource,
    researchWorkspace,
    researchCompany,
    companyRemoved,
    writeNote,
    saveNote,
  };
}

export type MemoryWrites = ReturnType<typeof memoryWrites>;
