import {
  and,
  type Collection,
  eq,
  type InitialQueryBuilder,
  isNull,
  queryOnce,
  type Ref,
  useLiveQuery,
} from "@tanstack/react-db";
import { memoryFactsCollection, type MemoryFactRow } from "./memory-facts.ts";
import { memorySourcesCollection, type MemorySourceRow } from "./memory-sources.ts";
import { type MemoryTarget, recordOf } from "./memory.ts";

/**
 * One memory's rows from the synced copy (ADR 0037): the workspace's sources and facts filtered
 * to a record, or to the workspace's own memory. Graphs read them live; nothing asks the API.
 */

/** Each record kind's column on a copied source or fact. */
const COLUMNS = { company: "company_id", contact: "contact_id", deal: "deal_id" } as const;

interface RecordColumns {
  readonly company_id: string | null;
  readonly contact_id: string | null;
  readonly deal_id: string | null;
}

/** A row in the target's memory: its record's, or the workspace's own (no record set). */
function inMemory(row: Ref<RecordColumns>, target: MemoryTarget) {
  const record = recordOf(target);

  return record
    ? eq(row[COLUMNS[record.kind]], record.id)
    : and(isNull(row.company_id), isNull(row.contact_id), isNull(row.deal_id));
}

/** The queries for one memory's sources and facts, over the given collections. */
export function memoryQueries(
  target: MemoryTarget,
  sources: Collection<MemorySourceRow, string | number>,
  facts: Collection<MemoryFactRow, string | number>,
) {
  return {
    sources: (q: InitialQueryBuilder) =>
      q.from({ source: sources }).where(({ source }) => inMemory(source, target)),
    facts: (q: InitialQueryBuilder) =>
      q.from({ fact: facts }).where(({ fact }) => inMemory(fact, target)),
  };
}

const workspaceQueries = (workspaceId: string, target: MemoryTarget) =>
  memoryQueries(target, memorySourcesCollection(workspaceId), memoryFactsCollection(workspaceId));

/**
 * A memory's rows, live (subscribing starts the sync). `ready` once both collections have their
 * first sync: before then an empty memory is unknown, not empty.
 */
export function useMemoryRows(workspaceId: string, target: MemoryTarget) {
  const queries = workspaceQueries(workspaceId, target);
  const sources = useLiveQuery({ query: queries.sources });
  const facts = useLiveQuery({ query: queries.facts });

  return {
    sources: sources.data ?? [],
    facts: facts.data ?? [],
    ready: sources.isReady && facts.isReady,
  };
}

/** A memory's rows once, after the collections' first sync: for warming its graph's layout. */
export async function loadMemoryRows(workspaceId: string, target: MemoryTarget) {
  const queries = workspaceQueries(workspaceId, target);

  const [sources, facts] = await Promise.all([
    queryOnce(queries.sources),
    queryOnce(queries.facts),
  ]);

  return { sources, facts };
}

/** Starts the workspace's memory sync, so its graphs open from local rows. */
export function preloadMemory(workspaceId: string) {
  return Promise.all([
    memorySourcesCollection(workspaceId).preload(),
    memoryFactsCollection(workspaceId).preload(),
  ]);
}
