import { type MemoryRows, storeSourceId, toMemoryGraph } from "@comp/core/memory";
import type { MemoryFactRow } from "./memory-facts.ts";
import type { MemorySourceRow } from "./memory-sources.ts";
import { type MemoryTarget, recordOf } from "./memory.ts";

/**
 * A memory graph from the synced copy (ADR 0037): pure, so the Knowledge tab, Workspace Memory and
 * the layout warm-up draw the same graph. The reads that pick a memory's rows are in
 * `memory-sync.ts`.
 */

const newestFirst = (a: { created_at: string }, b: { created_at: string }) =>
  b.created_at.localeCompare(a.created_at);

/**
 * One memory's copied rows as the shared builder reads them, newest first. Row ids carry the
 * memory's owner (`copiedSourceId`); the builder and the source sheet use the store's ids, so the
 * research source is `website-research` again.
 */
export function memoryRows(
  sources: readonly MemorySourceRow[],
  facts: readonly MemoryFactRow[],
): MemoryRows {
  return {
    sources: sources.toSorted(newestFirst).map((source) => ({
      id: storeSourceId(source.id),
      kind: source.kind,
      title: source.title,
      summary: source.summary,
      status: source.status,
      createdAt: source.created_at,
      updatedAt: source.updated_at,
    })),
    facts: facts.toSorted(newestFirst).map((fact) => ({
      id: fact.id,
      sourceId: fact.source_id === null ? null : storeSourceId(fact.source_id),
      text: fact.text,
      isStatic: fact.is_static,
      isLatest: fact.is_latest,
      isForgotten: fact.is_forgotten,
      version: fact.version,
      createdAt: fact.created_at,
      updatedAt: fact.updated_at,
    })),
  };
}

/** A memory's graph around its core: the record (or workspace) named `title`. */
export function syncedMemoryGraph(
  workspaceId: string,
  target: MemoryTarget,
  rows: { readonly sources: readonly MemorySourceRow[]; readonly facts: readonly MemoryFactRow[] },
  title: string,
) {
  return toMemoryGraph(workspaceId, memoryRows(rows.sources, rows.facts), {
    kind: recordOf(target)?.kind ?? "workspace",
    title,
  });
}
