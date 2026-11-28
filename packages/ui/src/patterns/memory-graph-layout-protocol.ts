import type { GraphApiDocument, GraphPosition, GraphPositions } from "@supermemory/memory-graph";

export type { GraphPosition, GraphPositions } from "@supermemory/memory-graph";

/**
 * What a layout reads from a source: its id and its facts' ids and links, in order. Titles and
 * text don't move nodes, so the worker gets this much and no more.
 */
export interface LayoutDocument {
  readonly id: string;
  readonly memories: readonly {
    readonly id: string;
    readonly memoryRelations?: GraphApiDocument["memories"][number]["memoryRelations"];
    readonly parentMemoryId?: string | null;
  }[];
}

/** A layout job for the worker. */
export interface LayoutRequest {
  readonly id: number;
  readonly documents: readonly LayoutDocument[];
}

/** The worker's answer: positions as ids plus a flat x, y list (transferable), or an error. */
export type LayoutResponse =
  | { readonly id: number; readonly ids: readonly string[]; readonly xy: Float64Array }
  | { readonly id: number; readonly error: string };

/** The part of the graph's sources that places their nodes; display fields are dropped. */
export function layoutDocuments(documents: readonly LayoutDocument[]): LayoutDocument[] {
  return documents.map((document) => ({
    id: document.id,
    memories: document.memories.map((memory) => ({
      id: memory.id,
      memoryRelations: memory.memoryRelations,
      parentMemoryId: memory.parentMemoryId,
    })),
  }));
}

export function encodePositions(positions: GraphPositions) {
  const ids = [...positions.keys()];
  const xy = new Float64Array(ids.length * 2);

  ids.forEach((id, index) => {
    const position = positions.get(id);

    xy[index * 2] = position?.x ?? 0;
    xy[index * 2 + 1] = position?.y ?? 0;
  });

  return { ids, xy };
}

export function decodePositions(ids: readonly string[], xy: Float64Array) {
  const positions = new Map<string, GraphPosition>();

  ids.forEach((id, index) =>
    positions.set(id, { x: xy[index * 2] ?? 0, y: xy[index * 2 + 1] ?? 0 }),
  );

  return positions;
}
