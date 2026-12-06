import type { MemoryFactRow, MemoryRows, MemorySourceRow } from "@comp/core/memory";
import { Context, Effect, Layer } from "effect";
import { Database } from "../../platform/database.ts";
import type { StoreError } from "../../platform/failures.ts";
import { Postgres } from "../../platform/postgres.ts";
import { prismaMemoryMirror } from "./memory-mirror-pg.ts";

/** Who a copied memory is about: at most one record id is set, none for the workspace's own. */
export interface CopyOwner {
  readonly workspaceId: string;
  readonly companyId: string | null;
  readonly contactId: string | null;
  readonly dealId: string | null;
}

type Call<A> = Effect.Effect<A, StoreError>;

/**
 * The copy of each memory that Electric syncs (ADR 0017, 0037): `memory_source` rows keyed by
 * `copiedSourceId`, and `memory_fact` rows keyed by Supermemory's fact ids. The Memory service is
 * its only writer. `memory-mirror-pg.ts` is the Postgres adapter, `memory-mirror-memory.ts` the
 * in-memory one for tests.
 */
export interface MemoryMirrorService {
  /**
   * Makes the copy of one memory equal `rows`, in one transaction: new and changed rows are
   * written, missing ones deleted. Rows that did not change are left alone, so Electric sends
   * nothing for them. A pending note (`keepsPending`) missing from `rows` stays: the store may not
   * list it yet. Returns how many it kept, so the job reads again until the store has them.
   */
  readonly replace: (owner: CopyOwner, rows: MemoryRows, now: Date) => Call<number>;
  /**
   * Writes a member's note as a processing source before the store has it, so it shows at once
   * (optimistic, like CRM records), and returns the write's txid. Null when the id is taken.
   */
  readonly addPending: (
    owner: CopyOwner,
    source: MemorySourceRow,
    now: Date,
  ) => Call<number | null>;
  /** Flags one memory's facts as forgotten at once, such as a fact a member forgot. */
  readonly forget: (owner: CopyOwner, factIds: readonly string[]) => Call<void>;
  /** Drops a source and, by cascade, its facts at once, such as a source a member deleted. */
  readonly removeSource: (workspaceId: string, sourceId: string) => Call<void>;
  /** Memories with no copied source: every workspace's own, and its live companies, contacts and deals. */
  readonly uncopied: () => Call<readonly CopyOwner[]>;
  /** The workspace's memories with a copied source still processing, each once. */
  readonly unsettled: (workspaceId: string) => Call<readonly CopyOwner[]>;
}

export class MemoryMirror extends Context.Service<MemoryMirror, MemoryMirrorService>()(
  "@comp/api/memory/MemoryMirror",
) {
  /** The Postgres adapter. */
  static readonly layer = Layer.effect(
    MemoryMirror,
    Effect.gen(function* () {
      return prismaMemoryMirror(yield* Database, yield* Postgres);
    }),
  );
}

const time = (iso: string) => new Date(iso);

/** How long a pending note may be missing from the store before a copy drops it. */
export const PENDING_GRACE_MS = 2 * 60_000;

/**
 * Whether a copy keeps a source the store did not list: a note written to the copy first
 * (`addPending`) is still processing for up to PENDING_GRACE_MS while the store write runs. After
 * that the store is the truth again, so a note whose write failed goes.
 */
export const keepsPending = (
  row: { kind: string | null; status: string; createdAt: Date },
  now: Date,
) =>
  // Only member notes are written to the copy first; other sources follow the store at once.
  row.kind === "member_note" &&
  row.status === "processing" &&
  now.getTime() - row.createdAt.getTime() < PENDING_GRACE_MS;

function sameSource(row: SourceValues, source: SourceValues) {
  return (
    row.kind === source.kind &&
    row.title === source.title &&
    row.summary === source.summary &&
    row.status === source.status &&
    row.createdAt.getTime() === source.createdAt.getTime() &&
    row.updatedAt.getTime() === source.updatedAt.getTime()
  );
}

function sameFact(row: FactValues, fact: FactValues) {
  return (
    row.sourceId === fact.sourceId &&
    row.text === fact.text &&
    row.isStatic === fact.isStatic &&
    row.isLatest === fact.isLatest &&
    row.isForgotten === fact.isForgotten &&
    row.version === fact.version &&
    row.createdAt.getTime() === fact.createdAt.getTime() &&
    row.updatedAt.getTime() === fact.updatedAt.getTime()
  );
}

export interface SourceValues {
  readonly kind: string;
  readonly title: string;
  readonly summary: string | null;
  readonly status: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

interface FactValues {
  readonly sourceId: string | null;
  readonly text: string;
  readonly isStatic: boolean;
  readonly isLatest: boolean;
  readonly isForgotten: boolean;
  readonly version: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export const sourceValues = (source: MemorySourceRow): SourceValues => ({
  // The store has no kind for older sources; the graph draws them as plain sources.
  kind: source.kind ?? "source",
  title: source.title,
  summary: source.summary,
  status: source.status,
  createdAt: time(source.createdAt),
  updatedAt: time(source.updatedAt),
});

const factValues = (fact: MemoryFactRow): FactValues => ({
  sourceId: fact.sourceId,
  text: fact.text,
  isStatic: fact.isStatic,
  isLatest: fact.isLatest,
  isForgotten: fact.isForgotten,
  version: fact.version,
  createdAt: time(fact.createdAt),
  updatedAt: time(fact.updatedAt),
});

interface SavedSource extends SourceValues {
  readonly id: string;
}

interface SavedFact extends FactValues {
  readonly id: string;
}

/** What `replace` writes to make one memory's copy equal `rows`, from the rows it holds now. */
export interface ReplacePlan {
  readonly goneSources: readonly string[];
  readonly goneFacts: readonly string[];
  /** Pending notes the store did not list, kept (`keepsPending`). */
  readonly pending: number;
  /** New and changed sources, each id once. */
  readonly sources: readonly (SourceValues & { readonly id: string })[];
  /**
   * New and changed facts, each id once. A new id another memory holds is in here too: the
   * upsert leaves it where it is.
   */
  readonly facts: readonly (FactValues & { readonly id: string })[];
}

/** The last row for each id: one statement can't write a row twice. */
const lastById = <T extends { readonly id: string }>(rows: readonly T[]) => [
  ...new Map(rows.map((row) => [row.id, row])).values(),
];

export function planReplace(
  saved: { readonly sources: readonly SavedSource[]; readonly facts: readonly SavedFact[] },
  rows: MemoryRows,
  now: Date,
): ReplacePlan {
  const keepSources = new Set(rows.sources.map((source) => source.id));
  const keepFacts = new Set(rows.facts.map((fact) => fact.id));
  const missing = saved.sources.filter((row) => !keepSources.has(row.id));
  const sourceById = new Map(saved.sources.map((row) => [row.id, row]));
  const factById = new Map(saved.facts.map((row) => [row.id, row]));

  return {
    goneSources: missing.filter((row) => !keepsPending(row, now)).map((row) => row.id),
    goneFacts: saved.facts.map((row) => row.id).filter((id) => !keepFacts.has(id)),
    pending: missing.filter((row) => keepsPending(row, now)).length,
    sources: lastById(rows.sources).flatMap((source) => {
      const values = sourceValues(source);
      const row = sourceById.get(source.id);

      return row && sameSource(row, values) ? [] : [{ id: source.id, ...values }];
    }),
    facts: lastById(rows.facts).flatMap((fact) => {
      const values = factValues(fact);
      const row = factById.get(fact.id);

      return row && sameFact(row, values) ? [] : [{ id: fact.id, ...values }];
    }),
  };
}

/** One JSON array of rows, read back with `json_to_recordset`: one parameter for any number. */
const ownerJson = (owner: CopyOwner) => ({
  workspace_id: owner.workspaceId,
  company_id: owner.companyId,
  contact_id: owner.contactId,
  deal_id: owner.dealId,
});

export const sourcesJson = (owner: CopyOwner, sources: ReplacePlan["sources"]) =>
  JSON.stringify(
    sources.map((source) => ({
      id: source.id,
      ...ownerJson(owner),
      kind: source.kind,
      title: source.title,
      summary: source.summary,
      status: source.status,
      created_at: source.createdAt.toISOString(),
      updated_at: source.updatedAt.toISOString(),
    })),
  );

export const factsJson = (owner: CopyOwner, facts: ReplacePlan["facts"]) =>
  JSON.stringify(
    facts.map((fact) => ({
      id: fact.id,
      ...ownerJson(owner),
      source_id: fact.sourceId,
      text: fact.text,
      is_static: fact.isStatic,
      is_latest: fact.isLatest,
      is_forgotten: fact.isForgotten,
      version: fact.version,
      created_at: fact.createdAt.toISOString(),
      updated_at: fact.updatedAt.toISOString(),
    })),
  );
