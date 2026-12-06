/** The memory service's pure rules: subjects, owners, limits, keys and its answers' shapes. */
import { createHash } from "node:crypto";
import {
  Invalid,
  Knowledge,
  NoActiveWorkspace,
  NotFound,
  UpstreamUnavailable,
} from "@comp/core/api";
import { isCompanyId } from "@comp/core/company";
import { isContactId, isDealId } from "@comp/core/records";
import {
  type FactPage,
  type MemoryProfile,
  type MemorySubject,
  memoryNamespace,
  type SourceSummary,
} from "@comp/memory";
import { Schema } from "effect";
import type { MemoryCopyJob } from "./memory-copy.ts";
import type { CopyOwner } from "./memory-mirror.ts";

/** The caller of an agent endpoint: a verified MCP token's user and workspace. */
export interface AgentCaller {
  readonly userId: string;
  readonly workspaceId: string;
}

export type AgentResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly status: 400 | 403 | 404 | 502; readonly message: string };

export interface Hit {
  readonly factId: string;
  readonly text: string;
  readonly companyId: string | null;
}

/** The record a memory call is about; with none, the workspace's own memory. At most one. */
export type Target = {
  readonly companyId?: string | undefined;
  readonly contactId?: string | undefined;
  readonly dealId?: string | undefined;
};

/** Research holds a profile or a deal brief, so it may be longer than a note. */
export const MAX_RESEARCH_CHARACTERS = 12_000;

export const FACT_LIMIT = 100;
export const SOURCE_LIMIT = 20;
export const RECALL_COMPANIES = 3;

/** Newest sources copied per memory, with their facts: what the client's graph draws. */
export const GRAPH_SOURCES = 60;

/** A copy refreshed this recently is left alone, unless a write marked it stale. */
export const FRESH_SECONDS = 15 * 60;

/** Memories one `refresh` call queues. */
export const REFRESH_BATCH = 8;

export const freshKey = (ns: string) => `memory:fresh:${ns}`;

/** Set once the backfill has run (ADR 0037); delete it to run the backfill again. */
export const BACKFILL_KEY = "memory:backfill:v1";
export const BACKFILL_SECONDS = 365 * 24 * 60 * 60;

/** The backfill lets this many of a workspace's copies start at a time, one group per step. */
export const BACKFILL_GROUP = 4;
export const BACKFILL_STEP_MS = 10_000;

/** Queue calls the backfill makes at once. */
export const BACKFILL_CONCURRENCY = 25;

/** The backfill waits this long after start-up. */
export const BACKFILL_DELAY = "30 seconds";

/**
 * Knowledge reads (the agent's) are cached under the memory's generation, which every write moves
 * on, so a write is never followed by an older answer. A hit older than CACHE_SOFT_MS is served
 * and reloaded behind it. Copy jobs read the generation too, to detect a racing write.
 */
export const CACHE_SECONDS = 60 * 60;
export const CACHE_SOFT_MS = 60_000;

/** Outlives anything cached under it. */
export const GENERATION_SECONDS = 7 * 24 * 60 * 60;

export const generationKey = (ns: string) => `memory:gen:${ns}`;

export const knowledgeKey = (ns: string, generation: number) =>
  `memory:knowledge:${ns}:${generation}`;

export const decodeCachedKnowledge = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ at: Schema.Number, value: Knowledge })),
);

/** Nothing is cached while a source is still being read: its facts are still arriving. */
export const allRead = (sources: readonly { readonly status: string }[]) =>
  sources.every((source) => source.status !== "processing");

export const NO_KNOWLEDGE: Knowledge = { enabled: false, profile: [], facts: [], sources: [] };

/** A memory as its Knowledge tab shows it, from three store reads. */
export function toKnowledge(
  profile: MemoryProfile,
  page: FactPage,
  sources: readonly SourceSummary[],
): Knowledge {
  const lasting = [...profile.static, ...profile.dynamic];
  const seen = new Set<string>();

  return {
    enabled: true,
    profile: lasting.flatMap((entry) => {
      if (seen.has(entry.factId)) return [];

      seen.add(entry.factId);

      return [{ id: entry.factId, text: entry.text }];
    }),
    facts: page.facts.map((fact) => ({
      id: fact.id,
      text: fact.text,
      isStatic: fact.isStatic,
      isInference: fact.isInference,
      createdAt: fact.createdAt,
    })),
    sources: sources.map((source) => ({
      id: source.sourceId,
      kind: source.kind,
      title: source.title,
      status: source.status,
      updatedAt: source.updatedAt,
    })),
  };
}

export const noWorkspace = () =>
  new NoActiveWorkspace({ message: "Choose a workspace you belong to first" });

const NOT_FOUND = {
  company: "Company not found",
  contact: "Contact not found",
  deal: "Deal not found",
} as const;

export const recordNotFound = (subject: MemorySubject) =>
  new NotFound({ message: subject.type === "workspace" ? "Not found" : NOT_FOUND[subject.type] });

export const oneRecord = () => new Invalid({ message: "A memory is about one record at a time." });

export const unavailable = () =>
  new UpstreamUnavailable({ message: "Memory is unavailable right now. Try again." });

export const memoryOff = () =>
  new UpstreamUnavailable({ message: "Memory isn't set up on this server (SUPERMEMORY_API_KEY)." });

export const noRecord = {
  ok: false,
  status: 404,
  message: "No such record in this workspace.",
} as const;

/** The subject a target names, or null when it names more than one record. */
export function subjectOf(target: Target): MemorySubject | null {
  const named = [target.companyId, target.contactId, target.dealId].filter(Boolean).length;

  if (named > 1) return null;

  if (target.companyId) return { type: "company", companyId: target.companyId };

  if (target.contactId) return { type: "contact", contactId: target.contactId };

  if (target.dealId) return { type: "deal", dealId: target.dealId };

  return { type: "workspace" };
}

/** Whether an id has the right shape for its subject, before any database read. */
export function wellFormed(subject: MemorySubject) {
  switch (subject.type) {
    case "workspace":
      return true;
    case "company":
      return isCompanyId(subject.companyId);
    case "contact":
      return isContactId(subject.contactId);
    case "deal":
      return isDealId(subject.dealId);
  }
}

/** The copy's columns for a memory (ADR 0037). */
export function ownerOf(workspaceId: string, subject: MemorySubject): CopyOwner {
  return {
    workspaceId,
    companyId: subject.type === "company" ? subject.companyId : null,
    contactId: subject.type === "contact" ? subject.contactId : null,
    dealId: subject.type === "deal" ? subject.dealId : null,
  };
}

/** The id in front of a memory's copied source ids: its record's, or the workspace's. */
export function ownerIdOf(owner: CopyOwner) {
  return owner.companyId ?? owner.contactId ?? owner.dealId ?? owner.workspaceId;
}

/** The memory a copy job is about; null when its data names more than one record. */
export function jobSubject(job: MemoryCopyJob) {
  return subjectOf({
    companyId: job.companyId ?? undefined,
    contactId: job.contactId ?? undefined,
    dealId: job.dealId ?? undefined,
  });
}

/** The memory a copied row names; null when its ids can't name one. */
export function subjectOfOwner(prefix: string, owner: CopyOwner): MemorySubject | null {
  const subject = subjectOf({
    companyId: owner.companyId ?? undefined,
    contactId: owner.contactId ?? undefined,
    dealId: owner.dealId ?? undefined,
  });

  try {
    if (subject) memoryNamespace(prefix, owner.workspaceId, subject);

    return subject;
  } catch {
    return null;
  }
}

/** A member's own namespace, for their stated preferences: one per workspace. */
export const personalNamespace = (prefix: string, caller: AgentCaller) =>
  prefix +
  "_prefs_" +
  createHash("sha256")
    .update(JSON.stringify([caller.workspaceId, caller.userId]))
    .digest("hex");
