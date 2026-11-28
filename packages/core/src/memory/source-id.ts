/**
 * A copied source's row id in `memory_source` (ADR 0037). Supermemory's source ids are unique only
 * within one memory (every memory's research source is `website-research`), so the copy puts the
 * id of the record the memory is about in front, or the workspace's id for its own memory.
 */
export const copiedSourceId = (ownerId: string, sourceId: string) => `${ownerId}:${sourceId}`;

/**
 * The store's source id in a copied row id: what the graph builder compares with
 * `RESEARCH_SOURCE`, and what the source sheet asks the API for.
 */
export function storeSourceId(rowId: string) {
  const at = rowId.indexOf(":");

  return at === -1 ? rowId : rowId.slice(at + 1);
}
