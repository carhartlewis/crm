// The geometry of the certificate watermark (the onboarding backdrop): fine horizontal wave lines
// that rise and darken a little where they cross the Comp AI mark, so the mark reads in the lines
// themselves, with no edge. A moving pointer sends a light ripple through the lines around it, and
// a click starts a stronger ripple at its point that dies away. Pure
// numbers and path strings: the component in components/certificate-watermark.tsx draws them.

/** The drawing's own units: the desktop app's sign-in window. Larger boxes crop it. */
export const DRAWING_WIDTH = 1280;
export const DRAWING_HEIGHT = 820;

/** How many strengths the mark fades in through, so its edge never shows. */
export const LEVELS = 8;

/** The space between two lines. */
const GAP = 8;

/** The points along a line. */
const STEP = 6;

/** The mark's size, centred. Its path is drawn in a 272-unit square. */
const LOGO = 760;
const MARK_UNITS = 272;

/** How far a line rises where it is fully inside the mark. */
const RISE = GAP * 0.85;

const LOGO_LEFT = DRAWING_WIDTH / 2 - LOGO / 2;
const LOGO_TOP = DRAWING_HEIGHT / 2 - LOGO / 2;

/** The pointer's ripple: its height at full strength, its reach, its wavelength and how fast it travels out. */
const RIPPLE_HEIGHT = GAP * 0.4;
const RIPPLE_RADIUS = 130;
const RIPPLE_REACH = RIPPLE_RADIUS * 2.5;
const RIPPLE_WAVE = 13;
const RIPPLE_SPEED = 8;

/** How much pointer travel, in drawing units, takes the ripple from still to full strength. */
const FULL_SWEEP = 550;

/** How fast the ripple dies away once the pointer stops: its strength falls by e every this many ms. */
const SETTLE_MS = 550;

/** A click's ripple: its height, its reach and how fast it dies away (by e every this many seconds). */
const DROP_HEIGHT = GAP * 0.65;
const DROP_RADIUS = 140;
const DROP_FADE = 0.55;

/** When a click's ripple can't be seen any more. */
export const DROP_LIFE = 2.5;

/** How fast the pointer's light comes and goes: it closes by e every this many ms. */
const FOLLOW_MS = 220;

/** Below this strength the ripple can't be seen, so the lines go back to rest. */
export const STILL = 0.015;

type Polygon = [number, number][];

/** Every line of the watermark, sampled at the same points along x. */
export interface WatermarkLines {
  /** Points along each line. */
  columns: number;
  rows: number;
  /** Each point's resting height, row by row. */
  heights: Float32Array;
  /** Each point's mark strength: 0 on the paper, up to LEVELS fully inside the mark. */
  levels: Uint8Array;
}

/** A ripple started where the pointer clicked, in drawing units, `age` seconds ago. */
export interface Drop {
  x: number;
  y: number;
  age: number;
}

/** Everything that moves the lines in one frame: the pointer's ripple and the clicks' ripples still running. */
export interface Waves {
  wake?: Ripple;
  drops: Drop[];
}

/** A ripple centred on the pointer, in drawing units. `strength` is 0 (still) to 1; `time` is in seconds. */
export interface Ripple {
  x: number;
  y: number;
  strength: number;
  time: number;
}

/** The mark's outline as polygons (curves cut into short lines), for an even-odd inside test. */
function markPolygons(path: string): Polygon[] {
  const tokens = path.match(/[MLQZ]|-?[\d.]+/g) ?? [];
  const polygons: Polygon[] = [];
  let current: Polygon = [];
  let index = 0;
  let command = "";
  let penX = 0;
  let penY = 0;
  const next = () => Number(tokens[index++]);

  while (index < tokens.length) {
    const token = tokens[index] ?? "";

    if (/[MLQZ]/.test(token)) {
      command = token;
      index++;
    }

    if (command === "Z") {
      if (current.length) polygons.push(current);
      current = [];
      continue;
    }

    if (command === "M") {
      if (current.length) polygons.push(current);
      penX = next();
      penY = next();
      current = [[penX, penY]];
      command = "L";
      continue;
    }

    if (command === "L") {
      penX = next();
      penY = next();
      current.push([penX, penY]);
      continue;
    }

    const controlX = next();
    const controlY = next();
    const endX = next();
    const endY = next();

    for (let k = 1; k <= 6; k++) {
      const t = k / 6;
      const a = (1 - t) ** 2;
      const b = 2 * (1 - t) * t;
      const c = t * t;
      current.push([a * penX + b * controlX + c * endX, a * penY + b * controlY + c * endY]);
    }

    penX = endX;
    penY = endY;
  }

  if (current.length) polygons.push(current);

  return polygons;
}

/** Where the mark's edges cross the level line at v, sorted, for an even-odd fill along it. */
function crossings(polygons: Polygon[], v: number) {
  const xs: number[] = [];

  for (const polygon of polygons) {
    for (let a = 0, b = polygon.length - 1; a < polygon.length; b = a++) {
      const [xa, ya] = polygon[a] ?? [0, 0];
      const [xb, yb] = polygon[b] ?? [0, 0];

      if (ya > v !== yb > v) xs.push(((xb - xa) * (v - ya)) / (yb - ya) + xa);
    }
  }

  return xs.toSorted((left, right) => left - right);
}

/**
 * How much of a small square around a point lies inside the mark, 0 to 1, eased, so the lines
 * bend smoothly. The mark is sampled once on a grid, and a summed-area table gives each square's
 * share in four reads.
 */
function coverageOf(polygons: Polygon[]) {
  const cell = 3;
  const size = Math.ceil(LOGO / cell) + 1;
  const stride = size + 1;
  const sums = new Float32Array(stride * stride);

  // One scan per grid row: a point is inside when an odd number of edge crossings lie right of it.
  for (let row = 0; row < size; row++) {
    const xs = crossings(polygons, ((row * cell + cell / 2) / LOGO) * MARK_UNITS);
    let passed = 0;
    let line = 0;

    for (let col = 0; col < size; col++) {
      const u = ((col * cell + cell / 2) / LOGO) * MARK_UNITS;

      while (passed < xs.length && (xs[passed] ?? 0) <= u) passed++;

      line += (xs.length - passed) % 2;
      sums[(row + 1) * stride + col + 1] = (sums[row * stride + col + 1] ?? 0) + line;
    }
  }

  const at = (row: number, col: number) =>
    sums[Math.max(0, Math.min(size, row)) * stride + Math.max(0, Math.min(size, col))] ?? 0;

  const reach = Math.round((LOGO * 0.02) / cell);
  const area = (2 * reach + 1) * (2 * reach + 1);

  return (x: number, y: number) => {
    const col = Math.round((x - LOGO_LEFT) / cell);
    const row = Math.round((y - LOGO_TOP) / cell);

    if (col < -reach || row < -reach || col > size + reach || row > size + reach) return 0;

    const top = row - reach;
    const bottom = row + reach + 1;
    const left = col - reach;
    const right = col + reach + 1;
    const k = (at(bottom, right) - at(top, right) - at(bottom, left) + at(top, left)) / area;

    return k * k * (3 - 2 * k);
  };
}

/** Samples every line once: its resting height at each point, and how strongly the mark shows there. */
export function buildLines(markPath: string): WatermarkLines {
  const coverage = coverageOf(markPolygons(markPath));
  const columns = Math.floor(DRAWING_WIDTH / STEP) + 1;
  const rows = Math.ceil((DRAWING_HEIGHT - GAP / 2) / GAP);
  const heights = new Float32Array(rows * columns);
  const levels = new Uint8Array(rows * columns);

  for (let row = 0; row < rows; row++) {
    const y = GAP / 2 + row * GAP;

    for (let col = 0; col < columns; col++) {
      const x = col * STEP;
      const k = coverage(x, y);

      heights[row * columns + col] = y + 2.5 * Math.sin(x / 20.5 + y / 45.5) - RISE * k;
      levels[row * columns + col] = Math.round(k * LEVELS);
    }
  }

  return { columns, rows, heights, levels };
}

/** How far the ripple moves the point at (x, y): crests travel out from the pointer and fade with distance. */
export function rippleOffset(ripple: Ripple, x: number, y: number) {
  const dx = x - ripple.x;
  const dy = y - ripple.y;

  if (ripple.strength <= 0 || Math.abs(dx) > RIPPLE_REACH || Math.abs(dy) > RIPPLE_REACH) return 0;

  const distance = Math.hypot(dx, dy);
  const envelope = Math.exp(-((distance / RIPPLE_RADIUS) ** 2));

  return (
    -RIPPLE_HEIGHT *
    ripple.strength *
    envelope *
    Math.cos(distance / RIPPLE_WAVE - ripple.time * RIPPLE_SPEED)
  );
}

/** How far a click's ripple moves the point at (x, y): crests travel out from the click and die away. */
export function dropOffset(drop: Drop, x: number, y: number) {
  const reach = DROP_RADIUS * 2.5;
  const dx = x - drop.x;
  const dy = y - drop.y;

  if (drop.age < 0 || drop.age > DROP_LIFE || Math.abs(dx) > reach || Math.abs(dy) > reach) {
    return 0;
  }

  const distance = Math.hypot(dx, dy);

  return (
    -DROP_HEIGHT *
    Math.exp(-drop.age / DROP_FADE) *
    Math.exp(-((distance / DROP_RADIUS) ** 2)) *
    Math.cos(distance / RIPPLE_WAVE - drop.age * RIPPLE_SPEED)
  );
}

/** How far all the waves together move the point at (x, y). */
export function waveOffset(waves: Waves, x: number, y: number) {
  let offset = waves.wake ? rippleOffset(waves.wake, x, y) : 0;

  for (const drop of waves.drops) offset += dropOffset(drop, x, y);

  return offset;
}

/** The point's height in this frame: at rest, or moved by the waves. */
function heightAt(lines: WatermarkLines, at: number, x: number, waves?: Waves) {
  const rest = lines.heights[at] ?? 0;

  return waves ? rest + waveOffset(waves, x, rest) : rest;
}

/**
 * The path for each strength: every line in full at index 0 (the paper), then the parts over the
 * mark at each darker strength, drawn over it. With waves, the points they reach move.
 */
export function drawLevels(lines: WatermarkLines, waves?: Waves): string[] {
  const paths: string[] = Array.from({ length: LEVELS + 1 }, () => "");

  for (let row = 0; row < lines.rows; row++) {
    let level = 0;

    for (let col = 0; col < lines.columns; col++) {
      const at = row * lines.columns + col;
      const x = col * STEP;
      const point = `${x},${heightAt(lines, at, x, waves).toFixed(1)}`;
      const now = lines.levels[at] ?? 0;

      paths[0] += `${col === 0 ? "M" : "L"}${point}`;

      if (now !== level) {
        if (level) paths[level] += `L${point}`;

        if (now) paths[now] += `M${point}`;
        level = now;
      } else if (level) {
        paths[level] += `L${point}`;
      }
    }
  }

  return paths;
}

/**
 * Only the lines within `radius` of (x, y), for the pointer's light: the paper's lines, and the
 * mark's parts of them. A light is small, so it never redraws the whole drawing.
 */
export function drawLight(
  lines: WatermarkLines,
  centre: [number, number],
  radius: number,
  waves?: Waves,
): [string, string] {
  const [cx, cy] = centre;
  const top = Math.max(0, Math.floor((cy - radius - GAP / 2) / GAP));
  const bottom = Math.min(lines.rows - 1, Math.ceil((cy + radius - GAP / 2) / GAP));
  const left = Math.max(0, Math.floor((cx - radius) / STEP));
  const right = Math.min(lines.columns - 1, Math.ceil((cx + radius) / STEP));
  let paper = "";
  let mark = "";

  for (let row = top; row <= bottom; row++) {
    let inMark = false;

    for (let col = left; col <= right; col++) {
      const at = row * lines.columns + col;
      const x = col * STEP;
      const point = `${x},${heightAt(lines, at, x, waves).toFixed(1)}`;
      const now = (lines.levels[at] ?? 0) > 0;

      paper += `${col === left ? "M" : "L"}${point}`;

      if (now || inMark) mark += `${now && !inMark ? "M" : "L"}${point}`;
      inMark = now;
    }
  }

  return [paper, mark];
}

/**
 * A point in a box of `width` by `height` as drawing units. The drawing covers the box and is
 * centred (`xMidYMid slice`), so the longer side is cropped.
 */
export function toDrawing(x: number, y: number, width: number, height: number): [number, number] {
  const scale = Math.max(width / DRAWING_WIDTH, height / DRAWING_HEIGHT) || 1;

  return [
    (x - (width - DRAWING_WIDTH * scale) / 2) / scale,
    (y - (height - DRAWING_HEIGHT * scale) / 2) / scale,
  ];
}

/** The ripple's strength after the pointer moves `travel` drawing units: more travel, more ripple, up to 1. */
export function excite(strength: number, travel: number) {
  return Math.min(1, strength + travel / FULL_SWEEP);
}

/** The ripple's strength after `elapsed` ms with no new movement. */
export function settle(strength: number, elapsed: number) {
  return strength * Math.exp(-Math.max(0, elapsed) / SETTLE_MS);
}

/** A value `elapsed` ms closer to its target, so the pointer's light never pops in or out. */
export function follow(value: number, target: number, elapsed: number) {
  return target + (value - target) * Math.exp(-Math.max(0, elapsed) / FOLLOW_MS);
}
