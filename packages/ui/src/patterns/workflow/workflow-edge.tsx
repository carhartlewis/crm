import { type Edge, type EdgeProps, getBezierPath, Position, useInternalNode } from "@xyflow/react";
import { edgeEnds } from "./edge-path";

// Ported from comp-neo (packages/ui/src/patterns/workflow-editor/workflow-edge.tsx).
// A floating edge: its ends are where the line between the two cards' centres
// meets each card's border box, not fixed handles, so a fan-out or a merge
// spreads along the borders. Nothing draws until both ends are measured. No
// arrowheads, no labels. The state class on the edge (workflow-canvas.css)
// sets the stroke: solid, dashed or dotted, moving or still. The hue never
// changes.

export type WorkflowEdge = Edge;

export function WorkflowEdgeView({ source, target }: EdgeProps<WorkflowEdge>) {
  const sourceNode = useInternalNode(source);
  const targetNode = useInternalNode(target);

  if (!sourceNode?.measured.width || !sourceNode.measured.height) return null;

  if (!targetNode?.measured.width || !targetNode.measured.height) return null;

  const ends = edgeEnds(
    {
      x: sourceNode.internals.positionAbsolute.x,
      y: sourceNode.internals.positionAbsolute.y,
      width: sourceNode.measured.width,
      height: sourceNode.measured.height,
    },
    {
      x: targetNode.internals.positionAbsolute.x,
      y: targetNode.internals.positionAbsolute.y,
      width: targetNode.measured.width,
      height: targetNode.measured.height,
    },
  );

  const [path] = getBezierPath({
    sourceX: ends.start.x,
    sourceY: ends.start.y,
    sourcePosition: Position.Bottom,
    targetX: ends.end.x,
    targetY: ends.end.y,
    targetPosition: Position.Top,
    curvature: ends.curvature,
  });

  return <path className="react-flow__edge-path" d={path} fill="none" />;
}
