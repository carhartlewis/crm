import type {
  Invalid,
  Knowledge,
  MemoryHit,
  MemorySourceDetail,
  NoActiveWorkspace,
  NotFound,
  UpstreamUnavailable,
} from "@comp/core/api";
import { memoryNamespace } from "@comp/memory";
import type { Recall } from "@comp/memory/recall";
import { Cause, Context, Effect, FiberMap, FiberSet, Layer } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { Kv } from "../../platform/kv.ts";
import type { Actor } from "../companies/companies.ts";
import { agentMethods } from "./memory-agent.ts";
import { MemoryBackend } from "./memory-backend.ts";
import { memoryCache } from "./memory-cache.ts";
import { MemoryCopies } from "./memory-copies.ts";
import type { CopyAgain, MemoryCopyJob } from "./memory-copy.ts";
import { memoryCopyJobs } from "./memory-copy-job.ts";
import type { MemoryCore } from "./memory-core.ts";
import { type CompanyRow, MemoryDirectory } from "./memory-directory.ts";
import { memoryKv } from "./memory-kv-adapter.ts";
import { memberMethods } from "./memory-members.ts";
import { MemoryMirror } from "./memory-mirror.ts";
import {
  type AgentCaller,
  type AgentResult,
  BACKFILL_DELAY,
  type Hit,
  type Target,
} from "./memory-rules.ts";
import { memoryWrites } from "./memory-writes.ts";

/**
 * Workspace and record memory (ADR 0014): the workspace's own, and each company's, contact's
 * and deal's. Supermemory stores the sources and extracts the facts; this service checks
 * membership, picks the namespace, and writes the sources: website research when a workspace or
 * company is created, members' notes, and what the agent sends.
 * Deciding what a chat adds (Jev) is the agent's job, not the API's.
 */

export { supermemoryKey } from "./memory-backend.ts";

export type { CompanyRow, ContactRow, DealRow, WorkspaceRow } from "./memory-directory.ts";

export { BACKFILL_KEY, subjectOf } from "./memory-rules.ts";

export type { AgentCaller, AgentResult, Hit } from "./memory-rules.ts";

type MemoryError = NoActiveWorkspace | NotFound | Invalid | UpstreamUnavailable;

type Agent$<T> = Effect.Effect<AgentResult<T>>;

export interface MemoryService {
  /** The workspace's own memory, or the record's the target names. */
  readonly knowledge: (actor: Actor, input: Target) => Effect.Effect<Knowledge, MemoryError>;
  readonly source: (
    actor: Actor,
    input: Target & { id: string },
  ) => Effect.Effect<MemorySourceDetail, MemoryError>;
  readonly deleteSource: (
    actor: Actor,
    input: Target & { id: string },
  ) => Effect.Effect<void, MemoryError>;
  readonly search: (
    actor: Actor,
    input: Target & { q: string },
  ) => Effect.Effect<readonly MemoryHit[], MemoryError>;
  /**
   * Adds a member's note under the id the browser chose (`newNoteSourceId`): its processing row
   * is written to the copy at once and the txid returned, like a Comp AI record write. The store
   * write follows in the background.
   */
  readonly addNote: (
    actor: Actor,
    input: Target & { id: string; text: string },
  ) => Effect.Effect<{ readonly txid: number }, MemoryError>;
  /** Starts website research for the workspace or a company, in the background. */
  readonly research: (actor: Actor, input: Target) => Effect.Effect<void, MemoryError>;
  readonly forget: (
    actor: Actor,
    input: Target & { factId: string },
  ) => Effect.Effect<void, MemoryError>;
  /**
   * Queues copies of the workspace's stale memories (its own first, then contacts and deals with
   * a source still processing, then its companies), a few per call, off the request path. ⌘K
   * calls it when it opens.
   */
  readonly refresh: (actor: Actor) => Effect.Effect<void, MemoryError>;

  /** Work after a write elsewhere; it ends when the research does. Never fails; failures are logged. */
  readonly researchWorkspace: (workspaceId: string) => Effect.Effect<void>;
  readonly researchCompany: (workspaceId: string, companyId: string) => Effect.Effect<void>;
  readonly companyRemoved: (workspaceId: string, companyId: string) => Effect.Effect<void>;
  /**
   * Copies one memory from the store into Postgres: the copy job. Returns the job again, later,
   * while a source is still being read or a write raced it; null when done. Never fails.
   */
  readonly copy: (job: MemoryCopyJob) => Effect.Effect<CopyAgain | null>;
  /**
   * Queues a copy of every memory that has no copied source yet, a few at a time per workspace.
   * Runs once per deployment (a Kv flag); returns how many it queued.
   */
  readonly backfill: () => Effect.Effect<number>;
  /** Waits until the background work started so far, and any it starts, is done. For tests. */
  readonly settled: Effect.Effect<void>;

  readonly agent: {
    readonly brandGuidelines: (
      caller: AgentCaller,
      input: Pick<Target, "companyId">,
    ) => Agent$<{ domain: string | null; source: string | null }>;
    /** Saved knowledge for a record read, without a relevance filter. */
    readonly knowledge: (caller: AgentCaller, input: Target) => Agent$<Knowledge>;
    readonly recall: (caller: AgentCaller, query: string) => Agent$<Recall>;
    readonly companies: (caller: AgentCaller) => Agent$<readonly CompanyRow[]>;
    readonly search: (
      caller: AgentCaller,
      input: Target & { query: string; scope?: "personal" | undefined },
    ) => Agent$<readonly Hit[]>;
    readonly remember: (
      caller: AgentCaller,
      input: Target & {
        scope?: "personal" | undefined;
        text: string;
        kind: "agent_fact" | "email";
        replaces?: string | undefined;
      },
    ) => Agent$<null>;
    readonly forget: (caller: AgentCaller, input: Target & { factId: string }) => Agent$<null>;
    /**
     * Saves what the agent's research found about a contact or deal as the record's research
     * source, replacing the earlier one. It becomes the core of the record's graph (ADR 0029).
     */
    readonly research: (caller: AgentCaller, input: Target & { content: string }) => Agent$<null>;
  };
}

export class Memory extends Context.Service<Memory, MemoryService>()("@comp/api/memory/Memory") {
  /**
   * Needs `MemoryBackend`, `MemoryDirectory`, `MemoryMirror`, `MemoryCopies` and `Kv`. With
   * memory on, it runs the copy worker and, once after start-up, the backfill.
   */
  static readonly layer = Layer.effect(
    Memory,
    Effect.gen(function* () {
      const backend = yield* MemoryBackend;
      const copies = yield* MemoryCopies;
      const fibers = yield* FiberSet.make();
      const loads = yield* FiberMap.make<string, Knowledge, StoreError>();

      const core: MemoryCore = {
        prefix: backend.prefix,
        store: backend.store,
        research: backend.research,
        directory: yield* MemoryDirectory,
        mirror: yield* MemoryMirror,
        copies,
        kv: memoryKv(yield* Kv),
        background: (label, work) =>
          FiberSet.run(
            fibers,
            work.pipe(
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logWarning(label, cause),
              ),
            ),
          ).pipe(Effect.asVoid),
        namespace: (workspaceId, subject) => memoryNamespace(backend.prefix, workspaceId, subject),
      };

      const cache = memoryCache(core, loads);
      const jobs = memoryCopyJobs(core, cache);
      const writes = memoryWrites(core, cache, jobs);

      // Memories written before the copy existed are queued once per deployment, after start-up.
      yield* copies
        .work(jobs.copy, jobs.backfill().pipe(Effect.delay(BACKFILL_DELAY)))
        .pipe(Effect.orDie);

      return Memory.of({
        ...memberMethods(core, cache, jobs, writes),
        researchWorkspace: writes.researchWorkspace,
        researchCompany: writes.researchCompany,
        companyRemoved: writes.companyRemoved,
        copy: jobs.copy,
        backfill: jobs.backfill,
        settled: FiberSet.awaitEmpty(fibers),
        agent: agentMethods(core, cache, writes),
      });
    }),
  );
}
