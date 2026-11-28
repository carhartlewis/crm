import { isLive } from "./run-state";
import type { NodeRunState, StepWriting } from "./types";

// The state of one edge, from the two nodes it joins (comp-neo's `edgeState`
// order). The state changes the stroke only: solid, dashed or dotted, moving
// or still, and its opacity. It never changes the hue (spec 8.3).

export const EDGE_STATES = ["idle", "done", "active", "canceled"] as const;

export type EdgeState = (typeof EDGE_STATES)[number];

/** The ends of an edge: each node's run state, and whether the agent writes the target. */
export type EdgeEnds = {
  source: NodeRunState;
  target: NodeRunState;
  targetWriting?: StepWriting["phase"];
};

/**
 * The first rule that matches wins: the target is being written, then the
 * target was canceled, then the source succeeded and the target runs, then
 * both succeeded. Any other edge is idle.
 */
export function edgeState(ends: EdgeEnds): EdgeState {
  if (ends.targetWriting && ends.targetWriting !== "settling") return "active";

  if (ends.target === "canceled") return "canceled";

  if (ends.source === "succeeded" && isLive(ends.target)) return "active";

  if (ends.source === "succeeded" && ends.target === "succeeded") return "done";

  return "idle";
}
