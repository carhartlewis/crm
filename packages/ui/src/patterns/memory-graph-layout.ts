import {
  buildGraphNodes,
  computeEdges,
  DEFAULT_COLORS,
  DENSE_GRAPH_STATIC_THRESHOLD,
  ForceSimulation,
  type GraphApiDocument,
  positionsOf,
  preSettleTickCount,
} from "@supermemory/memory-graph/layout";
import {
  encodePositions,
  type GraphPosition,
  type GraphPositions,
  type LayoutDocument,
  type LayoutRequest,
  type LayoutResponse,
} from "./memory-graph-layout-protocol";

/** Seeds that place nothing: a fresh layout, started at the forces' centre like the canvas's. */
const NO_SEEDS: GraphPositions = new Map();

/** A layout from scratch, run a few ticks at a time. */
export interface LayoutRun {
  /** Ticks until done or until `shouldYield` says stop; true once the layout is done. */
  readonly step: (shouldYield: () => boolean) => boolean;
  readonly positions: () => Map<string, GraphPosition>;
}

/**
 * The memory graph's own layout from scratch (the library's node construction, forces and
 * pre-layout ticks, without React), so the canvas can paint its result with no layout work.
 * The same documents give the same positions as the canvas's own layout with empty seeds.
 */
export function createLayoutRun(documents: readonly LayoutDocument[]): LayoutRun {
  // SAFETY: node construction and the forces read only ids, memories and their links, which
  // LayoutDocument keeps; the missing display fields only colour nodes.
  const sources = documents as GraphApiDocument[];

  const { nodes } = buildGraphNodes(
    sources,
    new Map(),
    null,
    0,
    0,
    DEFAULT_COLORS,
    "theme",
    NO_SEEDS,
  );

  const simulation = new ForceSimulation();

  // Past the library's dense threshold the canvas runs no simulation: nodes stay where placed.
  let remaining =
    nodes.length === 0 || nodes.length > DENSE_GRAPH_STATIC_THRESHOLD
      ? 0
      : preSettleTickCount(nodes.length);

  if (remaining > 0) simulation.prepare(nodes, computeEdges(sources));

  return {
    step: (shouldYield) => {
      while (remaining > 0) {
        simulation.tick();
        remaining -= 1;

        if (remaining === 0) simulation.destroy();
        else if (shouldYield()) break;
      }

      return remaining === 0;
    },
    positions: () => positionsOf(nodes),
  };
}

/** The layout worker's whole job: lay a graph out in one go and answer with its positions. */
export function answerLayoutRequest(request: LayoutRequest): LayoutResponse {
  try {
    const run = createLayoutRun(request.documents);

    run.step(() => false);

    return { id: request.id, ...encodePositions(run.positions()) };
  } catch (error) {
    return { id: request.id, error: error instanceof Error ? error.message : String(error) };
  }
}
