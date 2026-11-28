import { type EdgeState, edgeState } from "./edge-state";
import {
  type NodeRunState,
  type RunView,
  type StepWriting,
  TRIGGER_ID,
  type WorkflowEdgeView,
  type WorkflowView,
} from "./types";

// Ported from comp-neo (packages/ui/src/patterns/workflow-editor/graph.ts).
// A layered layout for the graph, top to bottom, with no layout library. A
// step sits one layer below the deepest step it waits for; the trigger is
// layer 0. Nodes in a layer keep definition order, left to right, and each
// layer is centred on x = 0. A row is as tall as its tallest measured node;
// before the canvas measures a node, its height is an estimate.

export const NODE_WIDTH = 300;

/** The trigger capsule is wider: a schedule sentence names the time, days and time zone. */
export const TRIGGER_WIDTH = 400;

export const GAP_X = 40;

export const GAP_Y = 56;

/** The trigger capsule with one trigger line. */
const TRIGGER_HEIGHT = 48;

/** Each trigger line after the first. */
const TRIGGER_LINE = 18;

/** A step's header band, name and label. */
const STEP_HEIGHT = 104;

/** The one line of grant chips. */
const GRANTS_HEIGHT = 28;

/** The error line below a failed step, outside its box. */
const ERROR_HEIGHT = 34;

/** One node as the layout sees it. */
export type GraphNode = {
  id: string;
  kind: "trigger" | "step";
  state: NodeRunState;
  /** Trigger lines, for the trigger's estimate. */
  triggerCount?: number;
  /** The step draws its grants line. */
  hasGrants?: boolean;
  /** The step draws its error line. */
  hasError?: boolean;
  writing?: StepWriting["phase"];
};

export type GraphEdge = { id: string; source: string; target: string; state: EdgeState };

export type Point = { x: number; y: number };

export type GraphLayout = {
  positions: ReadonlyMap<string, Point>;
  edges: readonly GraphEdge[];
  /** Node IDs in layout order: by y, then by x. Keyboard moves and the reveal stagger read it. */
  order: readonly string[];
};

/** Measured heights by node ID, from the canvas. */
export type MeasuredHeights = ReadonlyMap<string, number>;

export function nodeWidth(node: Pick<GraphNode, "kind">): number {
  return node.kind === "trigger" ? TRIGGER_WIDTH : NODE_WIDTH;
}

export function estimatedHeight(node: GraphNode): number {
  if (node.kind === "trigger")
    return TRIGGER_HEIGHT + Math.max(0, (node.triggerCount ?? 1) - 1) * TRIGGER_LINE;

  return STEP_HEIGHT + (node.hasGrants ? GRANTS_HEIGHT : 0) + (node.hasError ? ERROR_HEIGHT : 0);
}

/** The trigger's state in a run: done once the run started. */
export function triggerState(run: RunView | null | undefined): NodeRunState {
  if (!run) return "not_run";

  if (run.startedAt) return "succeeded";

  if (run.state === "canceled") return "canceled";

  return run.state === "waiting_slot" ? "waiting_slot" : "queued";
}

/** A step's state in a run; a step the run has not reached is `not_run`. */
export function stepState(run: RunView | null | undefined, key: string): NodeRunState {
  return run?.steps[key]?.state ?? "not_run";
}

/** The layout's nodes for a view and the run shown on it: the trigger first, then the steps. */
export function graphNodes(view: WorkflowView, run?: RunView | null): GraphNode[] {
  return [
    {
      id: TRIGGER_ID,
      kind: "trigger",
      state: triggerState(run),
      triggerCount: Math.max(1, view.triggers.length),
    },
    ...view.nodes.map((node): GraphNode => {
      const step = run?.steps[node.key];
      const state = step?.state ?? "not_run";

      return {
        id: node.key,
        kind: "step",
        state,
        hasGrants: node.grants.length > 0,
        hasError: (state === "failed" || state === "outcome_unknown") && Boolean(step?.error),
        writing: node.writing?.phase,
      };
    }),
  ];
}

/** Lays out the nodes. `stacked` puts one node per row by layer, for a narrow canvas. */
export function layoutGraph(
  nodes: readonly GraphNode[],
  edges: readonly WorkflowEdgeView[],
  options: { stacked?: boolean; measured?: MeasuredHeights } = {},
): GraphLayout {
  const stacked = options.stacked ?? false;
  const measured = options.measured ?? new Map<string, number>();
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const parents = new Map<string, string[]>();

  for (const edge of edges) {
    if (!byId.has(edge.from) || !byId.has(edge.to)) continue;

    parents.set(edge.to, [...(parents.get(edge.to) ?? []), edge.from]);
  }

  const depth = new Map<string, number>();

  const depthOf = (id: string, seen: ReadonlySet<string> = new Set()): number => {
    const known = depth.get(id);

    if (known !== undefined) return known;

    // A cycle is refused when a workflow is saved; this keeps a bad one from hanging the page.
    if (seen.has(id)) return 0;

    const from = parents.get(id) ?? [];
    const next = new Set(seen).add(id);

    const value =
      from.length === 0 ? 0 : 1 + Math.max(...from.map((parent) => depthOf(parent, next)));

    depth.set(id, value);

    return value;
  };

  const layers: GraphNode[][] = [];

  if (stacked) {
    const ordered = nodes.toSorted((a, b) => depthOf(a.id) - depthOf(b.id));

    for (const node of ordered) layers.push([node]);
  } else {
    for (const node of nodes) {
      const layer = depthOf(node.id);

      (layers[layer] ??= []).push(node);
    }
  }

  const heightOf = (node: GraphNode) => measured.get(node.id) ?? estimatedHeight(node);
  const positions = new Map<string, Point>();
  let y = 0;

  for (const layer of layers) {
    if (!layer || layer.length === 0) continue;

    const width =
      layer.reduce((sum, node) => sum + nodeWidth(node), 0) + (layer.length - 1) * GAP_X;

    let x = -width / 2;

    for (const node of layer) {
      positions.set(node.id, { x, y });
      x += nodeWidth(node) + GAP_X;
    }

    y += Math.max(...layer.map(heightOf)) + GAP_Y;
  }

  // Two edges between the same steps (each feeding its own input) are one line.
  const seen = new Set<string>();
  const graphEdges: GraphEdge[] = [];

  for (const edge of edges) {
    const source = byId.get(edge.from);
    const target = byId.get(edge.to);
    const id = `${edge.from}:${edge.to}`;

    if (!source || !target || seen.has(id)) continue;

    seen.add(id);
    graphEdges.push({
      id,
      source: edge.from,
      target: edge.to,
      state: edgeState({
        source: source.state,
        target: target.state,
        targetWriting: target.writing,
      }),
    });
  }

  const order = [...positions.entries()]
    .toSorted((a, b) => a[1].y - b[1].y || a[1].x - b[1].x)
    .map(([id]) => id);

  return { positions, edges: graphEdges, order };
}

/** A keyboard move on the canvas: through the layout order, or sideways in a row. */
export type CanvasMove = "next" | "previous" | "left" | "right" | "first" | "last";

/**
 * The node a key moves to from `current` (spec 8.3): j/k and ↓/↑ go through the
 * layout order, h/l and ←/→ go to the next node in the same row. With no
 * selection, a move selects the first node. At an end, the selection stays.
 */
export function moveSelection(
  layout: Pick<GraphLayout, "positions" | "order">,
  current: string | null,
  move: CanvasMove,
): string | null {
  const { order, positions } = layout;

  if (order.length === 0) return null;

  if (move === "first") return order[0] ?? null;

  if (move === "last") return order.at(-1) ?? null;

  const at = current === null ? -1 : order.indexOf(current);

  if (at === -1) return order[0] ?? null;

  if (move === "next") return order[Math.min(at + 1, order.length - 1)] ?? null;

  if (move === "previous") return order[Math.max(at - 1, 0)] ?? null;

  const here = positions.get(order[at] ?? "");

  if (!here) return current;

  const row = order.filter((id) => positions.get(id)?.y === here.y);
  const place = row.indexOf(order[at] ?? "");
  const next = move === "right" ? row[place + 1] : row[place - 1];

  return next ?? current;
}
