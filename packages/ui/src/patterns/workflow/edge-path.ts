// The arithmetic of a floating edge (spec 8.3), apart from xyflow: where the
// line between two cards' centres leaves the source's bottom border and
// enters the target's top border, and how much the bezier bends.

export type Box = { x: number; y: number; width: number; height: number };

const REACH_MIN = 24;

const REACH_MAX = 72;

const REACH_SCALE = 0.35;

function centre(box: Box) {
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), high);
}

/** Where the centre line crosses the source's bottom edge. A target level or above leaves from the bottom centre. */
export function exitPoint(source: Box, target: Box) {
  const from = centre(source);
  const to = centre(target);
  const bottom = source.y + source.height;
  const dy = to.y - from.y;

  if (dy <= 0) return { x: from.x, y: bottom };

  return {
    x: clamp(
      from.x + ((bottom - from.y) / dy) * (to.x - from.x),
      source.x,
      source.x + source.width,
    ),
    y: bottom,
  };
}

/** Where the centre line crosses the target's top edge. A source level or below enters at the top centre. */
export function entryPoint(target: Box, source: Box) {
  const from = centre(target);
  const to = centre(source);
  const dy = to.y - from.y;

  if (dy >= 0) return { x: from.x, y: target.y };

  return {
    x: clamp(
      from.x + ((target.y - from.y) / dy) * (to.x - from.x),
      target.x,
      target.x + target.width,
    ),
    y: target.y,
  };
}

/** Both ends and the curvature: `reach = clamp(|dx| × 0.35, 24, 72)`, `curvature = reach / max(dy, reach)`. */
export function edgeEnds(source: Box, target: Box) {
  const start = exitPoint(source, target);
  const end = entryPoint(target, source);
  const reach = clamp(Math.abs(end.x - start.x) * REACH_SCALE, REACH_MIN, REACH_MAX);

  return { start, end, curvature: reach / Math.max(end.y - start.y, reach) };
}
