import { createHash } from "node:crypto";
import {
  Invalid,
  Knowledge,
  type MemorySourceDetail,
  type MemoryHit,
  NoActiveWorkspace,
  NotFound,
  UpstreamUnavailable,
} from "@comp/core/api";
import { isCompanyId } from "@comp/core/company";
import { isContactId, isDealId } from "@comp/core/records";
import {
  copiedSourceId,
  isNoteSourceId,
  MAX_NOTE_CHARACTERS,
  type MemoryFactRow,
  type MemoryRows,
  memoryNoteError,
  RESEARCH_SOURCE,
} from "@comp/core/memory";
import type { CompanyResearcher } from "@comp/core/brand";
import type { Db } from "@comp/core/db";
import type { BatchKv as KvStore } from "@comp/core/kv";
import {
  EMPTY_PROFILE,
  type GraphSource,
  type MemoryFact,
  type MemorySource,
  type MemoryStore,
  type MemorySubject,
  memoryNamespace,
  memoryPrefix,
  mentionedCompanies,
  brandingText,
  researchText,
} from "@comp/memory";
import type { CompanyRecall, Recall } from "@comp/memory/recall";
import { createSupermemoryStore } from "@comp/memory/supermemory";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { AppConfig } from "../config.ts";
import type { Actor } from "./Companies.ts";
import { Brand } from "./Brand.ts";
import { Database } from "./Database.ts";
import { Kv } from "./Kv.ts";
import { Postgres } from "./Postgres.ts";
import {
  type CopyAgain,
  followUp,
  type MemoryCopyJob,
  type MemoryCopyQueue,
  noCopies,
  RACE_DELAY_MS,
} from "./memory-copy.ts";
import { createCopyQueue, startCopyWorker } from "./memory-copy-bullmq.ts";
import { type CopyOwner, type MemoryMirror, prismaMemoryMirror } from "./memory-mirror.ts";

/**
 * Workspace and record memory (ADR 0014): the workspace's own, and each company's, contact's
 * and deal's. Supermemory stores the sources and extracts the facts; this service checks
 * membership, picks the namespace, and writes the sources: website research when a workspace or
 * company is created, members' notes, and what the agent sends.
 * Deciding what a chat adds (Jev) is the agent's job, not the API's.
 */

export interface CompanyRow {
  readonly id: string;
  readonly name: string;
  readonly domain: string | null;
}

export interface ContactRow {
  readonly id: string;
  readonly name: string;
  readonly title: string | null;
  readonly companyName: string | null;
}

export interface DealRow {
  readonly id: string;
  readonly name: string;
  readonly companyName: string | null;
}

export interface WorkspaceRow {
  readonly id: string;
  readonly name: string;
  readonly website: string;
}

/** Comp AI rows memory reads. Prisma in production, a fake in tests. */
export interface MemoryDirectory {
  isMember(workspaceId: string, userId: string): Promise<boolean>;
  workspace(id: string): Promise<WorkspaceRow | null>;
  company(workspaceId: string, id: string): Promise<CompanyRow | null>;
  companies(workspaceId: string): Promise<readonly CompanyRow[]>;
  contact(workspaceId: string, id: string): Promise<ContactRow | null>;
  deal(workspaceId: string, id: string): Promise<DealRow | null>;
  userName(id: string): Promise<string | null>;
}

export interface MemoryDependencies {
  /** Null turns memory off: reads are empty and writes fail with a clear message. */
  readonly store: MemoryStore | null;
  readonly researcher: CompanyResearcher | null;
  readonly directory: MemoryDirectory;
  /** The copy of each memory that Electric syncs and ⌘K searches (ADR 0017, 0037). */
  readonly mirror: MemoryMirror;
  /** Where copy jobs wait (ADR 0037): BullMQ in the API. */
  readonly copies: MemoryCopyQueue;
  /** Marks which memories' copies are fresh, with a TTL. */
  readonly kv: KvStore;
  readonly prefix: string;
  readonly now: () => Date;
  readonly log: (message: string, cause?: unknown) => void;
  /**
   * Runs work off the request path, such as a note's store write. The work never rejects; tests
   * collect it to wait for it.
   */
  readonly background: (work: Promise<void>) => void;
}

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
type Target = {
  readonly companyId?: string | undefined;
  readonly contactId?: string | undefined;
  readonly dealId?: string | undefined;
};

type MemoryError = NoActiveWorkspace | NotFound | Invalid | UpstreamUnavailable;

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
   * is written to the copy at once and the txid returned, like a Comp AI record write. The store write
   * follows in the background.
   */
  readonly addNote: (
    actor: Actor,
    input: Target & { id: string; text: string },
  ) => Effect.Effect<{ readonly txid: number }, MemoryError>;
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

  /** Background work after a write elsewhere. Never throws; failures are logged. */
  readonly researchWorkspace: (workspaceId: string) => Promise<void>;
  readonly researchCompany: (workspaceId: string, companyId: string) => Promise<void>;
  readonly companyRemoved: (workspaceId: string, companyId: string) => Promise<void>;
  /**
   * Copies one memory from the store into Postgres: the copy job. Returns the job again, later,
   * while a source is still being read or a write raced it; null when done. Never throws.
   */
  readonly copy: (job: MemoryCopyJob) => Promise<CopyAgain | null>;
  /**
   * Queues a copy of every memory that has no copied source yet, a few at a time per workspace.
   * Runs once per deployment (a Kv flag); returns how many it queued.
   */
  readonly backfill: () => Promise<number>;

  readonly agent: {
    readonly brandGuidelines: (
      caller: AgentCaller,
      input: Pick<Target, "companyId">,
    ) => Promise<AgentResult<{ domain: string | null; source: string | null }>>;
    /** Saved knowledge for a record read, without a relevance filter. */
    readonly knowledge: (caller: AgentCaller, input: Target) => Promise<AgentResult<Knowledge>>;
    readonly recall: (caller: AgentCaller, query: string) => Promise<AgentResult<Recall>>;
    readonly companies: (caller: AgentCaller) => Promise<AgentResult<readonly CompanyRow[]>>;
    readonly search: (
      caller: AgentCaller,
      input: Target & { query: string; scope?: "personal" | undefined },
    ) => Promise<AgentResult<readonly Hit[]>>;
    readonly remember: (
      caller: AgentCaller,
      input: Target & {
        scope?: "personal" | undefined;
        text: string;
        kind: "agent_fact" | "email";
        replaces?: string | undefined;
      },
    ) => Promise<AgentResult<null>>;
    readonly forget: (
      caller: AgentCaller,
      input: Target & { factId: string },
    ) => Promise<AgentResult<null>>;
    /**
     * Saves what the agent's research found about a contact or deal as the record's research
     * source, replacing the earlier one. It becomes the core of the record's graph (ADR 0029).
     */
    readonly research: (
      caller: AgentCaller,
      input: Target & { content: string },
    ) => Promise<AgentResult<null>>;
  };
}

/** Research holds a profile or a deal brief, so it may be longer than a note. */
const MAX_RESEARCH_CHARACTERS = 12_000;

const FACT_LIMIT = 100;
const SOURCE_LIMIT = 20;
const RECALL_COMPANIES = 3;

/** Newest sources copied per memory, with their facts: what the client's graph draws. */
const GRAPH_SOURCES = 60;

/** Most facts copied per memory; a page is FACT_LIMIT facts. */
const MIRROR_LIMIT = 500;

/** A copy refreshed this recently is left alone, unless a write marked it stale. */
const FRESH_SECONDS = 15 * 60;

/** Memories one `refresh` call queues. */
const REFRESH_BATCH = 8;

const freshKey = (ns: string) => `memory:fresh:${ns}`;

/** Set once the backfill has run (ADR 0037); delete it to run the backfill again. */
export const BACKFILL_KEY = "memory:backfill:v1";
const BACKFILL_SECONDS = 365 * 24 * 60 * 60;

/** The backfill lets this many of a workspace's copies start at a time, one group per step. */
const BACKFILL_GROUP = 4;
const BACKFILL_STEP_MS = 10_000;

/** Queue calls the backfill makes at once. */
const BACKFILL_CONCURRENCY = 25;

/**
 * Knowledge reads (the agent's) are cached under the memory's generation, which every write moves
 * on, so a write is never followed by an older answer. A hit older than CACHE_SOFT_MS is served
 * and reloaded behind it. Copy jobs read the generation too, to detect a racing write.
 */
const CACHE_SECONDS = 60 * 60;
const CACHE_SOFT_MS = 60_000;

/** Outlives anything cached under it. */
const GENERATION_SECONDS = 7 * 24 * 60 * 60;

const generationKey = (ns: string) => `memory:gen:${ns}`;

const knowledgeKey = (ns: string, generation: number) => `memory:knowledge:${ns}:${generation}`;

const decodeCachedKnowledge = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ at: Schema.Number, value: Knowledge })),
);

/** Nothing is cached while a source is still being read: its facts are still arriving. */
const allRead = (sources: readonly { readonly status: string }[]) =>
  sources.every((source) => source.status !== "processing");

/** Every fact of a memory, newest first, up to MIRROR_LIMIT: one page after another. */
async function allFacts(
  memory: MemoryStore,
  ns: string,
  cursor: string | null = null,
  found: readonly MemoryFact[] = [],
): Promise<readonly MemoryFact[]> {
  const page = await memory.listFacts(ns, { cursor, limit: FACT_LIMIT });
  const facts = [...found, ...page.facts];

  return page.nextCursor !== null && facts.length < MIRROR_LIMIT
    ? allFacts(memory, ns, page.nextCursor, facts)
    : facts.slice(0, MIRROR_LIMIT);
}

/** A memory as its Knowledge tab shows it: three store reads. */
async function loadKnowledge(memory: MemoryStore, ns: string): Promise<Knowledge> {
  const [profile, page, sources] = await Promise.all([
    memory.profile(ns),
    memory.listFacts(ns, { cursor: null, limit: FACT_LIMIT }),
    memory.listSources(ns, SOURCE_LIMIT),
  ]);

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

/** Runs `work` on each item, `size` at a time, one batch after another. */
async function inBatches<T>(items: readonly T[], size: number, work: (item: T) => Promise<void>) {
  if (items.length === 0) return;

  await Promise.all(items.slice(0, size).map(work));
  await inBatches(items.slice(size), size, work);
}

/**
 * One memory's rows for the copy: the graph's sources and their facts, plus current facts of
 * older sources, with no source. Newest first, up to MIRROR_LIMIT facts. Source ids get the
 * owner's id in front (`copiedSourceId`), as their rows are keyed.
 */
function copiedRows(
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

const noWorkspace = () =>
  new NoActiveWorkspace({ message: "Choose a workspace you belong to first" });

const NOT_FOUND = {
  company: "Company not found",
  contact: "Contact not found",
  deal: "Deal not found",
} as const;

const recordNotFound = (subject: MemorySubject) =>
  new NotFound({ message: subject.type === "workspace" ? "Not found" : NOT_FOUND[subject.type] });

const oneRecord = () => new Invalid({ message: "A memory is about one record at a time." });

const unavailable = () =>
  new UpstreamUnavailable({ message: "Memory is unavailable right now. Try again." });

const memoryOff = () =>
  new UpstreamUnavailable({ message: "Memory isn't set up on this server (SUPERMEMORY_API_KEY)." });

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
function wellFormed(subject: MemorySubject) {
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
function ownerOf(workspaceId: string, subject: MemorySubject): CopyOwner {
  return {
    workspaceId,
    companyId: subject.type === "company" ? subject.companyId : null,
    contactId: subject.type === "contact" ? subject.contactId : null,
    dealId: subject.type === "deal" ? subject.dealId : null,
  };
}

/** The id in front of a memory's copied source ids: its record's, or the workspace's. */
function ownerIdOf(owner: CopyOwner) {
  return owner.companyId ?? owner.contactId ?? owner.dealId ?? owner.workspaceId;
}

/** The memory a copy job is about; null when its data names more than one record. */
function jobSubject(job: MemoryCopyJob) {
  return subjectOf({
    companyId: job.companyId ?? undefined,
    contactId: job.contactId ?? undefined,
    dealId: job.dealId ?? undefined,
  });
}

// Supermemory keeps only what the context calls worth remembering. Naming public facts matters:
// with only relationship facts in the brief, website research about a company yields few or none.
const BRANDING_SOURCE = "website-branding";

const BRAND_FACTS =
  "Remember brand guidelines as concrete facts about this company. Preserve exact palette values, logo variants and asset URLs, font families, weights and files, type scale, spacing, shadows, component styles and taglines. Attribute observed design choices to the website.";

function workspaceContext(workspace: WorkspaceRow) {
  return `Memory of ${workspace.name} (${workspace.website}), the company that uses this Comp AI workspace. Remember every concrete fact about ${workspace.name} as its own memory: what it does and sells, its industry, locations, people and their roles, customers, products, pricing, tools and ways of working. Public facts from its website are worth remembering. ${BRAND_FACTS}`;
}

function companyContext(workspace: WorkspaceRow | null, company: CompanyRow) {
  const owner = workspace?.name ?? "the workspace";
  const site = company.domain ? ` (${company.domain})` : "";

  return `Memory of ${company.name}${site}, a customer, prospect or partner that ${owner} tracks in Comp AI. Remember every concrete fact about ${company.name} as its own memory: what it does and sells, its industry, locations and offices, people and their roles, customers, portfolio or partners, products, size and contact details, and its needs, deals, tools, decisions and history with ${owner}. Public facts from its website are worth remembering. ${BRAND_FACTS}`;
}

function contactContext(workspace: WorkspaceRow | null, contact: ContactRow) {
  const owner = workspace?.name ?? "the workspace";
  const role = [contact.title, contact.companyName].filter(Boolean).join(" at ");
  const about = role ? ` (${role})` : "";

  return `Memory of ${contact.name}${about}, a person that ${owner} tracks in Comp AI. Remember every concrete fact about ${contact.name} as its own memory: their role, team and responsibilities, background, location, how they like to be contacted, what they care about, their needs, objections and decisions, and their history with ${owner}.`;
}

function dealContext(workspace: WorkspaceRow | null, deal: DealRow) {
  const owner = workspace?.name ?? "the workspace";
  const company = deal.companyName ? ` with ${deal.companyName}` : "";

  return `Memory of the deal "${deal.name}"${company}, which ${owner} tracks in Comp AI. Remember every concrete fact about this deal as its own memory: what is being bought and why, scope, pricing and budget, timeline, decision makers and process, competitors, risks, objections, next steps and agreements.`;
}

async function put(memory: MemoryStore, ns: string, source: MemorySource) {
  await memory.describeNamespace(ns, source.supportingContext);
  await memory.putSource(ns, source);
}

function toCompany(row: { id: string; name: string; domain: string | null }): CompanyRow {
  return { id: row.id, name: row.name, domain: row.domain };
}

export function makeMemory(deps: MemoryDependencies): MemoryService {
  const { store, directory } = deps;
  const researching = new Set<string>();

  const personal = (caller: AgentCaller) =>
    deps.prefix +
    "_prefs_" +
    createHash("sha256")
      .update(JSON.stringify([caller.workspaceId, caller.userId]))
      .digest("hex");

  const namespace = (workspaceId: string, subject: MemorySubject) =>
    memoryNamespace(deps.prefix, workspaceId, subject);

  /** A Kv call that only speeds things up: a failure is logged, never thrown. */
  const kvQuietly = async <A>(label: string, work: () => Promise<A>) => {
    try {
      return await work();
    } catch (cause) {
      deps.log(`memory: ${label} failed`, cause);

      return null;
    }
  };

  /** The memory's generation; null when the Kv can't say, and then nothing is cached. */
  const generation = (ns: string) =>
    kvQuietly("reading a generation", async () =>
      Number((await deps.kv.get(generationKey(ns))) ?? 0),
    );

  /**
   * After a write: the copy is out of date, so the next look refreshes it, and the memory moves
   * to a new generation, past its cached knowledge. A generation that starts over (its key
   * expired) could meet knowledge cached under the same number before, so that is dropped.
   */
  const markStale = async (ns: string) => {
    await Promise.all([
      kvQuietly("marking a copy stale", () => deps.kv.delete(freshKey(ns))),
      kvQuietly("starting a generation", async () => {
        const next = await deps.kv.increment(generationKey(ns), GENERATION_SECONDS);

        await deps.kv.delete(knowledgeKey(ns, next));
      }),
    ]);
  };

  const loadingKnowledge = new Map<string, Promise<Knowledge>>();

  /** Loads once per key at a time; concurrent callers share the load. */
  const reloadKnowledge = (key: string, load: () => Promise<Knowledge>) => {
    const pending = loadingKnowledge.get(key);

    if (pending) return pending;

    const loading = load()
      .then(async (value) => {
        if (allRead(value.sources)) {
          await kvQuietly("caching knowledge", () =>
            deps.kv.set(key, JSON.stringify({ at: deps.now().getTime(), value }), CACHE_SECONDS),
          );
        }

        return value;
      })
      .finally(() => loadingKnowledge.delete(key));

    loadingKnowledge.set(key, loading);

    return loading;
  };

  /**
   * A read-through cache for knowledge, keyed by the memory's generation, which is read before
   * loading: a load that races a write is stored under the old generation, where no one looks.
   * Kept only once every source is read. Kv failures fall back to the store.
   */
  const cachedKnowledge = async (ns: string, load: () => Promise<Knowledge>) => {
    const current = await generation(ns);

    if (current === null) return load();

    const key = knowledgeKey(ns, current);
    const raw = await kvQuietly("reading cached knowledge", () => deps.kv.get(key));
    const hit = Option.getOrNull(decodeCachedKnowledge(raw));

    if (!hit) return reloadKnowledge(key, load);

    if (deps.now().getTime() - hit.at > CACHE_SOFT_MS) {
      void reloadKnowledge(key, load).catch((cause) =>
        deps.log("memory: reloading cached knowledge failed", cause),
      );
    }

    return hit.value;
  };

  /** A fresh copy job for a memory. */
  const copyJob = (workspaceId: string, subject: MemorySubject): MemoryCopyJob => ({
    namespace: namespace(workspaceId, subject),
    ...ownerOf(workspaceId, subject),
    follows: 0,
    since: null,
  });

  /** Queues a copy of a memory (ADR 0037). Never throws: a failure is logged. */
  const queueCopy = async (workspaceId: string, subject: MemorySubject) => {
    if (!store) return;

    try {
      await deps.copies.enqueue(copyJob(workspaceId, subject));
    } catch (cause) {
      deps.log("memory: queueing a copy failed", cause);
    }
  };

  /** After a write: the copy is stale, and a copy job follows the write. */
  const afterWrite = async (workspaceId: string, subject: MemorySubject) => {
    await markStale(namespace(workspaceId, subject));
    await queueCopy(workspaceId, subject);
  };

  /** Writes a source, then marks its memory's copy stale, even when the write failed halfway. */
  const write = async (
    memory: MemoryStore,
    workspaceId: string,
    subject: MemorySubject,
    source: MemorySource,
  ) => {
    try {
      await put(memory, namespace(workspaceId, subject), source);
    } finally {
      await afterWrite(workspaceId, subject);
    }
  };

  /** Whether a memory's workspace or record still exists. */
  const stillThere = async (workspaceId: string, subject: MemorySubject) => {
    switch (subject.type) {
      case "workspace":
        return (await directory.workspace(workspaceId)) !== null;
      case "company":
        return (await directory.company(workspaceId, subject.companyId)) !== null;
      case "contact":
        return (await directory.contact(workspaceId, subject.contactId)) !== null;
      case "deal":
        return (await directory.deal(workspaceId, subject.dealId)) !== null;
    }
  };

  /**
   * The copy job: replaces a memory's rows with what the store holds. The generation is read
   * before the store, so a write that lands meanwhile is never overwritten by the older read: the
   * job reads again. While a source is still being read (or the store fails), it runs again with
   * backoff, and the copy stays stale.
   */
  const copy = async (job: MemoryCopyJob): Promise<CopyAgain | null> => {
    const subject = jobSubject(job);

    if (!store || !subject) return null;

    const owner = ownerOf(job.workspaceId, subject);
    const ns = namespace(job.workspaceId, subject);

    try {
      const before = await generation(ns);

      const [sources, listed] = await Promise.all([
        store.graph(ns, GRAPH_SOURCES),
        allFacts(store, ns),
      ]);

      if (before !== null && (await generation(ns)) !== before) {
        return { job, delayMs: RACE_DELAY_MS };
      }

      const pending = await deps.mirror.replace(
        owner,
        copiedRows(ownerIdOf(owner), sources, listed),
        deps.now(),
      );

      // A write between the check and the commit: the rows may be older than it.
      if (before !== null && (await generation(ns)) !== before) {
        return { job, delayMs: RACE_DELAY_MS };
      }

      // A note the store doesn't list yet is read again, until the store has it or its grace ends.
      if (!allRead(sources) || pending > 0) return followUp(job, deps.now().getTime());

      if (before !== null) {
        await deps.kv.set(freshKey(ns), "1", FRESH_SECONDS);

        // A write now finds this job running, so its own queue call does nothing: read again
        // rather than keep the fresh mark it may have cleared first.
        if ((await generation(ns)) !== before) {
          await kvQuietly("marking a copy stale", () => deps.kv.delete(freshKey(ns)));

          return { job, delayMs: RACE_DELAY_MS };
        }
      }

      return null;
    } catch (cause) {
      deps.log("memory: copying a memory failed", cause);

      // A record deleted since the job was queued can't hold rows: nothing to try again.
      const gone = await stillThere(job.workspaceId, subject).then(
        (found) => !found,
        () => false,
      );

      return gone ? null : followUp(job, deps.now().getTime());
    }
  };

  const isFresh = async (workspaceId: string, subject: MemorySubject) => {
    try {
      return (await deps.kv.get(freshKey(namespace(workspaceId, subject)))) !== null;
    } catch {
      return false;
    }
  };

  /** `isFresh` for many memories in one Kv read. */
  const areFresh = async (workspaceId: string, subjects: readonly MemorySubject[]) => {
    try {
      const values = await deps.kv.getMany(
        subjects.map((subject) => freshKey(namespace(workspaceId, subject))),
      );

      return values.map((value) => value !== null);
    } catch {
      return subjects.map(() => false);
    }
  };

  /** Queues a copy of a memory not copied in the last FRESH_SECONDS or written since. */
  const refreshIfStale = async (workspaceId: string, subject: MemorySubject) => {
    if (store && !(await isFresh(workspaceId, subject))) await queueCopy(workspaceId, subject);
  };

  /**
   * Queues up to REFRESH_BATCH stale copies: the workspace's own, unsettled contacts and deals,
   * then its companies.
   */
  const refreshWorkspace = async (workspaceId: string) => {
    try {
      const [companies, unsettled] = await Promise.all([
        directory.companies(workspaceId),
        deps.mirror.unsettled(workspaceId),
      ]);

      // Contacts and deals are not listed: only those whose copy still shows a source processing
      // (its job gave up following it), so their graphs never stay "learning".
      const records = unsettled.flatMap((owner) => {
        const subject = subjectOfOwner(owner);

        return subject?.type === "contact" || subject?.type === "deal" ? [subject] : [];
      });

      const memories: MemorySubject[] = [
        { type: "workspace" },
        ...records,
        ...companies.map((company) => ({ type: "company" as const, companyId: company.id })),
      ];

      const fresh = await areFresh(workspaceId, memories);
      const stale = memories.filter((_, index) => !fresh[index]).slice(0, REFRESH_BATCH);

      await Promise.all(stale.map((subject) => queueCopy(workspaceId, subject)));
    } catch (cause) {
      deps.log("memory: refreshing the workspace's copies failed", cause);
    }
  };

  /** The memory a copied row names; null when its ids can't name one. */
  const subjectOfOwner = (owner: CopyOwner): MemorySubject | null => {
    const subject = subjectOf({
      companyId: owner.companyId ?? undefined,
      contactId: owner.contactId ?? undefined,
      dealId: owner.dealId ?? undefined,
    });

    try {
      if (subject) namespace(owner.workspaceId, subject);

      return subject;
    } catch {
      return null;
    }
  };

  /**
   * Queues a copy of every memory with no copied source, once (the Kv flag). Each workspace's
   * memories start BACKFILL_GROUP at a time, one group every BACKFILL_STEP_MS, so one large
   * workspace doesn't hold up the rest. A failure clears the flag, so the next start tries again.
   */
  const backfill = async () => {
    if (!store) return 0;

    const first = await kvQuietly("starting the backfill", () =>
      deps.kv.increment(BACKFILL_KEY, BACKFILL_SECONDS),
    );

    if (first !== 1) return 0;

    try {
      const owners = await deps.mirror.uncopied();
      const counts = new Map<string, number>();

      const jobs = owners.flatMap((owner) => {
        const subject = subjectOfOwner(owner);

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

      await inBatches(jobs, BACKFILL_CONCURRENCY, ({ job, delayMs }) =>
        deps.copies.enqueue(job, delayMs),
      );

      deps.log(`memory: backfill queued ${jobs.length} copies`);

      return jobs.length;
    } catch (cause) {
      deps.log("memory: the backfill failed", cause);
      await kvQuietly("clearing the backfill flag", () => deps.kv.delete(BACKFILL_KEY));

      return 0;
    }
  };

  /** The membership check every call starts with. */
  const member = (actor: Actor) =>
    Effect.gen(function* () {
      const workspaceId = actor.activeWorkspaceId;

      if (!workspaceId) return yield* Effect.fail(noWorkspace());

      const ok = yield* Effect.promise(() => directory.isMember(workspaceId, actor.userId));

      return ok ? workspaceId : yield* Effect.fail(noWorkspace());
    });

  /** A store call; failures are logged and become `UpstreamUnavailable`. */
  const stored = <A>(label: string, work: (store: MemoryStore) => Promise<A>) =>
    store
      ? Effect.tryPromise({ try: () => work(store), catch: (cause) => cause }).pipe(
          Effect.tapError((cause) => Effect.sync(() => deps.log(`memory: ${label} failed`, cause))),
          Effect.mapError(unavailable),
        )
      : Effect.fail(memoryOff());

  /**
   * Who a subject is: its name, and the brief the store reads its sources with. Null when the
   * record isn't in the workspace.
   */
  const describe = async (
    workspaceId: string,
    subject: MemorySubject,
  ): Promise<{ readonly title: string; readonly context: string } | null> => {
    const workspace = await directory.workspace(workspaceId);

    switch (subject.type) {
      case "workspace":
        return workspace
          ? { title: workspace.name, context: workspaceContext(workspace) }
          : { title: "Workspace", context: "" };
      case "company": {
        const company = await directory.company(workspaceId, subject.companyId);

        return company && { title: company.name, context: companyContext(workspace, company) };
      }

      case "contact": {
        const contact = await directory.contact(workspaceId, subject.contactId);

        return contact && { title: contact.name, context: contactContext(workspace, contact) };
      }

      case "deal": {
        const deal = await directory.deal(workspaceId, subject.dealId);

        return deal && { title: deal.name, context: dealContext(workspace, deal) };
      }
    }
  };

  /**
   * Checks the record a target names is in the workspace (the workspace's own memory is not
   * looked up); its namespace and subject.
   */
  const target = (workspaceId: string, input: Target) =>
    Effect.gen(function* () {
      const subject = subjectOf(input);

      if (!subject) return yield* Effect.fail(oneRecord());

      const ns = namespace(workspaceId, subject);

      if (subject.type === "workspace") return { ns, subject };

      if (!wellFormed(subject)) return yield* Effect.fail(recordNotFound(subject));

      const about = yield* Effect.promise(() => describe(workspaceId, subject));

      return about ? { ns, subject } : yield* Effect.fail(recordNotFound(subject));
    });

  /** Queues a copy of a subject's memory when its copy is stale. */
  const followCopy = (workspaceId: string, subject: MemorySubject) => {
    void refreshIfStale(workspaceId, subject);
  };

  const knowledge = (ns: string) =>
    store
      ? stored("read", (memory) => cachedKnowledge(ns, () => loadKnowledge(memory, ns)))
      : Effect.succeed<Knowledge>({ enabled: false, profile: [], facts: [], sources: [] });

  /**
   * Forgets facts and flags them in the copy at once, then marks the memory stale and queues a
   * copy, even when one step failed.
   */
  const forgetFacts = async (
    memory: MemoryStore,
    workspaceId: string,
    subject: MemorySubject,
    factIds: readonly string[],
  ) => {
    try {
      await memory.forgetFacts(namespace(workspaceId, subject), factIds);
      await deps.mirror.forget(ownerOf(workspaceId, subject), factIds);
    } finally {
      await afterWrite(workspaceId, subject);
    }
  };

  /** Deletes a source and drops its rows from the copy at once, then as `forgetFacts`. */
  const deleteSource = async (
    memory: MemoryStore,
    workspaceId: string,
    subject: MemorySubject,
    sourceId: string,
  ) => {
    try {
      await memory.deleteSource(namespace(workspaceId, subject), sourceId);
      await deps.mirror.removeSource(
        workspaceId,
        copiedSourceId(ownerIdOf(ownerOf(workspaceId, subject)), sourceId),
      );
    } finally {
      await afterWrite(workspaceId, subject);
    }
  };

  /** Writes the website research for a subject, once at a time per namespace. */
  const runResearch = async (
    workspaceId: string,
    subject: MemorySubject,
    website: string | null,
    supportingContext: string,
  ) => {
    if (!store || !deps.researcher || !website) return;

    const ns = namespace(workspaceId, subject);

    if (researching.has(ns)) return;

    researching.add(ns);

    try {
      const found = await deps.researcher.research(website);
      const content = found && researchText(found, deps.now());

      if (!found || !content) {
        deps.log(`memory: no research found for ${website}`);

        return;
      }

      try {
        await store.describeNamespace(ns, supportingContext);
        const shared = { workspaceId, kind: "website_research" as const, supportingContext };
        const branding = brandingText(found);

        if (branding) {
          await store.putSource(ns, {
            ...shared,
            sourceId: BRANDING_SOURCE,
            title: `Branding: ${found.domain}`,
            content: branding,
          });
        }

        await store.putSource(ns, {
          ...shared,
          sourceId: RESEARCH_SOURCE,
          title: `Website research: ${found.domain}`,
          content,
        });
      } finally {
        await afterWrite(workspaceId, subject);
      }
    } catch (cause) {
      deps.log(`memory: research for ${website} failed`, cause);
    } finally {
      researching.delete(ns);
    }
  };

  const researchWorkspace = async (workspaceId: string) => {
    try {
      const workspace = await directory.workspace(workspaceId);

      if (workspace) {
        await runResearch(
          workspaceId,
          { type: "workspace" },
          workspace.website,
          workspaceContext(workspace),
        );
      }
    } catch (cause) {
      deps.log("memory: workspace research failed", cause);
    }
  };

  const researchCompany = async (workspaceId: string, companyId: string) => {
    try {
      const [workspace, company] = await Promise.all([
        directory.workspace(workspaceId),
        directory.company(workspaceId, companyId),
      ]);

      if (company?.domain) {
        await runResearch(
          workspaceId,
          { type: "company", companyId },
          company.domain,
          companyContext(workspace, company),
        );
      }
    } catch (cause) {
      deps.log("memory: company research failed", cause);
    }
  };

  /** What the agent remembers, under an id made here. Members' notes go through `saveNote`. */
  const writeNote = async (
    memory: MemoryStore,
    workspaceId: string,
    subject: MemorySubject,
    input: { text: string; kind: "agent_fact" | "email"; title: string },
  ) => {
    await write(memory, workspaceId, subject, {
      sourceId: `${input.kind}-${crypto.randomUUID()}`,
      workspaceId,
      kind: input.kind,
      title: input.title,
      content: input.text,
      supportingContext: (await describe(workspaceId, subject))?.context ?? "",
    });
  };

  /**
   * Writes a member's note, which the copy already shows (`addPending`), to the store: off the
   * request path. A failed write drops the row, so the graph matches the store. A copy follows
   * either way.
   */
  const saveNote = async (
    memory: MemoryStore,
    workspaceId: string,
    subject: MemorySubject,
    note: { sourceId: string; rowId: string; title: string; text: string },
  ) => {
    try {
      await put(memory, namespace(workspaceId, subject), {
        sourceId: note.sourceId,
        workspaceId,
        kind: "member_note",
        title: note.title,
        content: note.text,
        supportingContext: (await describe(workspaceId, subject))?.context ?? "",
      });
    } catch (cause) {
      deps.log("memory: saving a note failed", cause);

      try {
        await deps.mirror.removeSource(workspaceId, note.rowId);
      } catch (error) {
        deps.log("memory: dropping a failed note failed", error);
      }
    } finally {
      await afterWrite(workspaceId, subject);
    }
  };

  // Agent endpoints: the token already names the workspace; membership is checked again here.
  const agentCall = async <T>(
    caller: AgentCaller,
    work: (memory: MemoryStore) => Promise<AgentResult<T>>,
  ): Promise<AgentResult<T>> => {
    if (!store) return { ok: false, status: 502, message: "Memory isn't set up." };

    if (!(await directory.isMember(caller.workspaceId, caller.userId))) {
      return { ok: false, status: 403, message: "Not a member of this workspace." };
    }

    try {
      return await work(store);
    } catch (cause) {
      deps.log("memory: agent call failed", cause);

      return { ok: false, status: 502, message: "Memory is unavailable right now." };
    }
  };

  /** The subject an agent call names, when it is one record (or none) in the workspace. */
  const agentTarget = async (caller: AgentCaller, input: Target) => {
    const subject = subjectOf(input);

    if (!subject || !wellFormed(subject)) return null;

    if (subject.type === "workspace") return subject;

    return (await describe(caller.workspaceId, subject)) ? subject : null;
  };

  const noRecord = {
    ok: false,
    status: 404,
    message: "No such record in this workspace.",
  } as const;

  /** Recall never fails a turn: a store failure leaves that part empty. */
  const quietly = async <A>(fallback: A, work: () => Promise<A>) => {
    try {
      return await work();
    } catch (cause) {
      deps.log("memory: recall part failed", cause);

      return fallback;
    }
  };

  return {
    knowledge: (actor, input) =>
      Effect.gen(function* () {
        const workspaceId = yield* member(actor);
        const { ns, subject } = yield* target(workspaceId, input);

        followCopy(workspaceId, subject);

        return yield* knowledge(ns);
      }),

    source: (actor, input) =>
      Effect.gen(function* () {
        const workspaceId = yield* member(actor);
        const { ns } = yield* target(workspaceId, input);
        const found = yield* stored("source", (memory) => memory.getSource(ns, input.id));

        if (!found) return yield* Effect.fail(new NotFound({ message: "Source not found" }));

        return {
          id: found.sourceId,
          kind: found.kind,
          title: found.title,
          status: found.status,
          content: found.content,
          createdAt: found.createdAt,
          updatedAt: found.updatedAt,
        };
      }),

    deleteSource: (actor, input) =>
      Effect.gen(function* () {
        const workspaceId = yield* member(actor);
        const { subject } = yield* target(workspaceId, input);

        yield* stored("delete source", (memory) =>
          deleteSource(memory, workspaceId, subject, input.id),
        );
      }),

    search: (actor, input) =>
      Effect.gen(function* () {
        const workspaceId = yield* member(actor);
        const { ns } = yield* target(workspaceId, input);
        const query = input.q.trim().slice(0, 500);

        if (!query || !store) return [];

        const hits = yield* stored("search", (memory) =>
          memory.search(ns, { query, limit: 12, threshold: 0.3 }),
        );

        return hits.map((hit) => ({ id: hit.factId, text: hit.text, sourceId: hit.sourceId }));
      }),

    addNote: (actor, input) =>
      Effect.gen(function* () {
        const workspaceId = yield* member(actor);
        const text = input.text.trim();

        const problem = memoryNoteError(text);

        if (problem) return yield* Effect.fail(new Invalid({ message: problem }));

        if (!isNoteSourceId(input.id)) {
          return yield* Effect.fail(new Invalid({ message: "A note id is note- and a UUID." }));
        }

        const { ns, subject } = yield* target(workspaceId, input);

        if (!store) return yield* Effect.fail(memoryOff());

        const author = yield* Effect.promise(() => directory.userName(actor.userId));
        const title = `Note from ${author ?? "a member"}`;
        const owner = ownerOf(workspaceId, subject);
        const rowId = copiedSourceId(ownerIdOf(owner), input.id);
        const at = deps.now();

        // A new generation first: a copy that read the store before this note can't drop its row.
        yield* Effect.promise(() => markStale(ns));

        // The store write starts with the commit, not after the fiber resumes: an interrupted
        // request can't leave a row that nothing writes or copies.
        const txid = yield* Effect.tryPromise({
          try: async () => {
            const added = await deps.mirror.addPending(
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
            );

            if (added !== null) {
              deps.background(
                saveNote(store, workspaceId, subject, { sourceId: input.id, rowId, title, text }),
              );
            }

            return added;
          },
          catch: (cause) => cause,
        }).pipe(
          Effect.tapError((cause) =>
            Effect.sync(() => deps.log("memory: adding a note failed", cause)),
          ),
          Effect.mapError(unavailable),
        );

        if (txid === null) {
          return yield* Effect.fail(new Invalid({ message: "This note was already added." }));
        }

        return { txid };
      }),

    research: (actor, input) =>
      Effect.gen(function* () {
        const workspaceId = yield* member(actor);

        const { subject } = yield* target(workspaceId, input);

        // Only a workspace or a company has a website to read.
        if (subject.type === "contact" || subject.type === "deal") {
          return yield* Effect.fail(
            new Invalid({ message: "Only companies have a website to read." }),
          );
        }

        if (!store) return yield* Effect.fail(memoryOff());

        if (!deps.researcher) {
          return yield* Effect.fail(
            new UpstreamUnavailable({
              message: "Website research isn't set up on this server (CONTEXT_DEV_API_KEY).",
            }),
          );
        }

        // context.dev can take half a minute on a cold domain; the page shows the source when
        // it lands.
        void (subject.type === "company"
          ? researchCompany(workspaceId, subject.companyId)
          : researchWorkspace(workspaceId));
      }),

    forget: (actor, input) =>
      Effect.gen(function* () {
        const workspaceId = yield* member(actor);
        const { subject } = yield* target(workspaceId, input);

        yield* stored("forget", (memory) =>
          forgetFacts(memory, workspaceId, subject, [input.factId]),
        );
      }),

    refresh: (actor) =>
      Effect.gen(function* () {
        const workspaceId = yield* member(actor);

        if (!store) return;

        void refreshWorkspace(workspaceId);
      }),

    researchWorkspace,
    researchCompany,
    copy,
    backfill,

    // The company's copied rows go with it (foreign key cascade), so no copy is queued.
    async companyRemoved(workspaceId, companyId) {
      if (!store || !isCompanyId(companyId)) return;

      const ns = namespace(workspaceId, { type: "company", companyId });

      try {
        await store.deleteNamespace(ns);
        await markStale(ns);
      } catch (cause) {
        deps.log("memory: deleting a company's memory failed", cause);
      }
    },

    agent: {
      brandGuidelines: (caller, input) =>
        agentCall(caller, async (memory) => {
          const subject = await agentTarget(caller, input);

          if (!subject) return noRecord;
          const ns = namespace(caller.workspaceId, subject);

          const [source, domain] = await Promise.all([
            memory
              .getSource(ns, BRANDING_SOURCE)
              .then((brand) => brand ?? memory.getSource(ns, RESEARCH_SOURCE)),
            input.companyId
              ? directory
                  .company(caller.workspaceId, input.companyId)
                  .then((row) => row?.domain ?? null)
              : directory.workspace(caller.workspaceId).then((row) => row?.website ?? null),
          ]);

          return { ok: true, value: { domain, source: source?.content ?? null } };
        }),
      knowledge: (caller, input) =>
        agentCall(caller, async () => {
          const subject = await agentTarget(caller, input);

          if (!subject) return noRecord;

          return {
            ok: true,
            value: await Effect.runPromise(knowledge(namespace(caller.workspaceId, subject))),
          };
        }),

      recall: (caller, query) =>
        agentCall(caller, async (memory) => {
          const [workspace, companies] = await Promise.all([
            directory.workspace(caller.workspaceId),
            directory.companies(caller.workspaceId),
          ]);

          const own = namespace(caller.workspaceId, { type: "workspace" });
          const text = query.slice(0, 1_000);
          const named = mentionedCompanies(text, companies).slice(0, RECALL_COMPANIES);

          const [preferences, profile, relevant, recalled] = await Promise.all([
            quietly(EMPTY_PROFILE, () => memory.profile(personal(caller))),
            quietly(EMPTY_PROFILE, () => memory.profile(own)),
            quietly([], () =>
              text.trim() ? memory.search(own, { query: text, limit: 6 }) : Promise.resolve([]),
            ),
            Promise.all(
              named.map(async (company): Promise<CompanyRecall> => {
                const ns = namespace(caller.workspaceId, {
                  type: "company",
                  companyId: company.id,
                });

                const [companyProfile, hits] = await Promise.all([
                  quietly(EMPTY_PROFILE, () => memory.profile(ns)),
                  quietly([], () => memory.search(ns, { query: text, limit: 5 })),
                ]);

                return {
                  id: company.id,
                  name: company.name,
                  domain: company.domain,
                  profile: [...companyProfile.static, ...companyProfile.dynamic]
                    .slice(0, 12)
                    .map((entry) => entry.text),
                  relevant: hits.map((hit) => hit.text),
                };
              }),
            ),
          ]);

          return {
            ok: true,
            value: {
              workspace: {
                name: workspace?.name ?? "",
                profile: [...profile.static, ...profile.dynamic]
                  .slice(0, 15)
                  .map((entry) => entry.text),
                relevant: relevant.map((hit) => hit.text),
              },
              preferences: [...preferences.static, ...preferences.dynamic]
                .slice(0, 15)
                .map((entry) => entry.text),
              companies: recalled,
            },
          };
        }),

      companies: (caller) =>
        agentCall(caller, async () => ({
          ok: true,
          value: await directory.companies(caller.workspaceId),
        })),

      search: (caller, input) =>
        agentCall(caller, async (memory) => {
          const subject = await agentTarget(caller, input);

          if (!subject) return noRecord;

          const hits = await memory.search(
            input.scope === "personal" ? personal(caller) : namespace(caller.workspaceId, subject),
            {
              query: input.query.slice(0, 1_000),
              limit: 10,
            },
          );

          return {
            ok: true,
            value: hits.map((hit) => ({
              factId: hit.factId,
              text: hit.text,
              companyId: input.companyId ?? null,
            })),
          };
        }),

      remember: (caller, input) =>
        agentCall(caller, async (memory) => {
          const text = input.text.trim();

          if (!text || text.length > MAX_NOTE_CHARACTERS) {
            return { ok: false, status: 400, message: "A fact must be 1 to 4,000 characters." };
          }

          if (input.scope === "personal") {
            const ns = personal(caller);
            await put(memory, ns, {
              workspaceId: caller.workspaceId,
              kind: "agent_fact",
              title: "Member preference",
              content: text,
              sourceId: "pref-" + createHash("sha256").update(text).digest("hex"),
              supportingContext: "Keep this member’s stated working preferences in their words.",
            });

            if (input.replaces) await memory.forgetFacts(ns, [input.replaces]);

            return { ok: true, value: null };
          }

          const subject = await agentTarget(caller, input);

          if (!subject) return noRecord;

          if (input.replaces) {
            await forgetFacts(memory, caller.workspaceId, subject, [input.replaces]);
          }

          await writeNote(memory, caller.workspaceId, subject, {
            kind: input.kind,
            text,
            title: input.kind === "email" ? "Sent email" : "Remembered by the agent",
          });

          return { ok: true, value: null };
        }),

      forget: (caller, input) =>
        agentCall(caller, async (memory) => {
          const subject = await agentTarget(caller, input);

          if (!subject) return noRecord;

          await forgetFacts(memory, caller.workspaceId, subject, [input.factId]);

          return { ok: true, value: null };
        }),

      research: (caller, input) =>
        agentCall(caller, async (memory) => {
          const content = input.content.trim();

          if (!content || content.length > MAX_RESEARCH_CHARACTERS) {
            return { ok: false, status: 400, message: "Research must be 1 to 12,000 characters." };
          }

          const subject = await agentTarget(caller, input);

          if (!subject) return noRecord;

          // Companies and the workspace keep their website research (ADR 0014).
          if (subject.type !== "contact" && subject.type !== "deal") {
            return { ok: false, status: 400, message: "Save research on a contact or a deal." };
          }

          const about = await describe(caller.workspaceId, subject);

          await write(memory, caller.workspaceId, subject, {
            sourceId: RESEARCH_SOURCE,
            workspaceId: caller.workspaceId,
            kind: "research",
            title: `Research: ${about?.title ?? "record"}`,
            content,
            supportingContext: about?.context ?? "",
          });

          return { ok: true, value: null };
        }),
    },
  };
}

/** The Prisma 8 directory. */
export function prismaMemoryDirectory(db: Db): MemoryDirectory {
  const orm = db.orm.public;

  return {
    isMember: async (workspaceId, userId) =>
      (await orm.Member.where({ organizationId: workspaceId, userId }).first()) !== null,
    workspace: async (id) => {
      const row = await orm.Workspace.where({ id }).first();

      return row ? { id: row.id, name: row.name, website: row.website } : null;
    },
    company: async (workspaceId, id) => {
      const row = await orm.Company.where({ workspaceId, id }).first();

      return row ? toCompany(row) : null;
    },
    // Archived companies stay: recall still names them and the agent can still file facts on them.
    companies: async (workspaceId) =>
      (await orm.Company.where({ workspaceId }).select("id", "name", "domain").all()).map(
        toCompany,
      ),
    contact: async (workspaceId, id) => {
      const row = await orm.Contact.where({ workspaceId, id }).first();

      if (!row) return null;

      const company = row.companyId
        ? await orm.Company.where({ workspaceId, id: row.companyId }).first()
        : null;

      return {
        id: row.id,
        name: [row.firstName, row.lastName].filter(Boolean).join(" "),
        title: row.title,
        companyName: company?.name ?? null,
      };
    },
    deal: async (workspaceId, id) => {
      const row = await orm.Deal.where({ workspaceId, id }).first();

      if (!row) return null;

      const company = await orm.Company.where({ workspaceId, id: row.companyId }).first();

      return { id: row.id, name: row.name, companyName: company?.name ?? null };
    },
    userName: async (id) => (await orm.User.where({ id }).first())?.name ?? null,
  };
}

/** Background logging: info for a message alone, a warning with its cause. */
function log(message: string, cause?: unknown) {
  Effect.runFork(cause === undefined ? Effect.logInfo(message) : Effect.logWarning(message, cause));
}

/** Supermemory's API key when memory is on: set and not blank. */
export const supermemoryKey = (key: Option.Option<Redacted.Redacted>) =>
  Option.filter(key, (value) => Redacted.value(value) !== "");

export class Memory extends Context.Service<Memory, MemoryService>()("@comp/api/services/Memory") {
  static readonly layer = Layer.effect(
    Memory,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const db = yield* Database;
      const kv = yield* Kv;
      const pool = yield* Postgres;

      const key = supermemoryKey(config.supermemoryApiKey);

      const researcher = yield* Brand;

      const prefix = yield* Option.match(config.memoryPrefix, {
        onSome: Effect.succeed,
        onNone: () => Effect.promise(() => memoryPrefix(config.authUrl.origin)),
      });

      yield* Effect.logInfo(
        `memory: ${Option.isSome(key) ? `supermemory (${prefix})` : "off"}, research: ${researcher ? "context.dev" : "off"}`,
      );

      const store = Option.match(key, {
        onSome: (apiKey) => createSupermemoryStore({ apiKey: Redacted.value(apiKey) }),
        onNone: () => null,
      });

      const redisUrl = Redacted.value(config.redisUrl);

      // With memory off there is nothing to copy: no queue and no worker.
      const queued = store
        ? yield* Effect.acquireRelease(
            Effect.sync(() => createCopyQueue(redisUrl)),
            ({ queue }) => Effect.promise(() => queue.close()),
          )
        : null;

      const memory = makeMemory({
        store,
        researcher,
        directory: prismaMemoryDirectory(db),
        mirror: prismaMemoryMirror(db, pool),
        copies: queued?.copies ?? noCopies,
        kv,
        prefix,
        now: () => new Date(),
        log,
        // `saveNote` catches its own failures.
        background: (work) => void work,
      });

      if (queued) {
        // Closing the worker lets running copies finish first.
        yield* Effect.acquireRelease(
          Effect.promise(() => startCopyWorker(redisUrl, queued.queue, memory.copy, log)),
          (worker) => Effect.promise(() => worker.close()),
        );

        // Memories written before the copy existed: queued once per deployment, after start-up.
        yield* Effect.promise(() => memory.backfill()).pipe(
          Effect.delay("30 seconds"),
          Effect.forkScoped,
        );
      }

      return memory;
    }),
  ).pipe(Layer.provide([Database.layer, Kv.layer, Brand.layer, Postgres.layer]));
}
