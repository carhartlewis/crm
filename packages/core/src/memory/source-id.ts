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

const NOTE_SOURCE_ID = /^note-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * A member note's store id, chosen by the browser so its optimistic row and the copied row share
 * one id and the graph node never swaps: `note-` and a v4 UUID.
 */
export const newNoteSourceId = () => `note-${crypto.randomUUID()}`;

/** Whether an id is a note id as `newNoteSourceId` makes them: the API accepts nothing else. */
export const isNoteSourceId = (id: string) => NOTE_SOURCE_ID.test(id);
