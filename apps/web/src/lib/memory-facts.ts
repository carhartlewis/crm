import { MEMORY_FACTS_SYNC_PATH } from "@comp/core/api";
import { electricCollectionOptions } from "@tanstack/electric-db-collection";
import { createCollection, useLiveQuery } from "@tanstack/react-db";
import { isoTimestamp, perWorkspace } from "./sync-collections.ts";

/**
 * A copied memory fact as Electric syncs it (ADR 0017, 0037). Read-only: the API copies facts
 * from Supermemory; members change memory through `/api/memory/*`. A type alias, not an
 * interface: TanStack DB rows need an implicit index signature.
 */
export type MemoryFactRow = {
  readonly id: string;
  readonly workspace_id: string;
  /** The source Supermemory read it from; null when it has none. */
  readonly source_id: string | null;
  /** The record the memory is about: at most one is set, none for the workspace's own memory. */
  readonly company_id: string | null;
  readonly contact_id: string | null;
  readonly deal_id: string | null;
  readonly text: string;
  readonly is_static: boolean;
  /** False once a newer version replaces it. */
  readonly is_latest: boolean;
  /** Graphs draw forgotten facts; ⌘K skips them. */
  readonly is_forgotten: boolean;
  readonly version: number;
  readonly created_at: string;
  readonly updated_at: string;
};

/** A fact ⌘K lists: forgotten and replaced facts stay in the copy only for the graph. */
export const isCurrentFact = (fact: MemoryFactRow) => fact.is_latest && !fact.is_forgotten;

/**
 * The record a fact's memory is about, with that memory's target; null for the workspace's own
 * memory.
 */
export function factRecord(fact: MemoryFactRow) {
  if (fact.company_id) {
    return {
      kind: "company",
      id: fact.company_id,
      target: { companyId: fact.company_id },
    } as const;
  }

  if (fact.contact_id) {
    return {
      kind: "contact",
      id: fact.contact_id,
      target: { contactId: fact.contact_id },
    } as const;
  }

  if (fact.deal_id) {
    return { kind: "deal", id: fact.deal_id, target: { dealId: fact.deal_id } } as const;
  }

  return null;
}

function createMemoryFactsCollection(workspaceId: string) {
  return createCollection(
    electricCollectionOptions<MemoryFactRow>({
      id: `memory-facts:${workspaceId}`,
      getKey: (fact) => fact.id,
      // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- TanStack DB's option name (an Electric "shape").
      shapeOptions: {
        url: new URL(MEMORY_FACTS_SYNC_PATH, window.location.origin).href,
        params: { workspace: workspaceId },
        parser: { timestamptz: isoTimestamp },
      },
    }),
  );
}

/** The workspace's copied facts: its own and every company's, contact's and deal's. */
export const memoryFactsCollection = perWorkspace(createMemoryFactsCollection);

/** The workspace's copied facts, live (subscribing starts the sync). */
export function useMemoryFacts(workspaceId: string): readonly MemoryFactRow[] {
  const { data = [] } = useLiveQuery({
    query: (q) => q.from({ fact: memoryFactsCollection(workspaceId) }),
  });

  return data;
}
