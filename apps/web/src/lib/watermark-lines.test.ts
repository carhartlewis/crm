import { expect, test } from "bun:test";
import { COMP_MARK_PATH } from "../components/brand.tsx";
import {
  buildLines,
  DRAWING_HEIGHT,
  DRAWING_WIDTH,
  DROP_LIFE,
  drawLevels,
  drawLight,
  dropOffset,
  excite,
  follow,
  LEVELS,
  rippleOffset,
  settle,
  STILL,
  toDrawing,
  waveOffset,
} from "./watermark-lines.ts";

const lines = buildLines(COMP_MARK_PATH);

const levelAt = (x: number, y: number) => {
  const col = Math.round((x / DRAWING_WIDTH) * (lines.columns - 1));
  const row = Math.round((y / DRAWING_HEIGHT) * (lines.rows - 1));

  return lines.levels[row * lines.columns + col] ?? 0;
};

test("the mark shows in the lines in the middle, and the corners are plain paper", () => {
  // The mark's solid left edge sits a little left of the centre.
  expect(levelAt(DRAWING_WIDTH / 2 - 300, DRAWING_HEIGHT / 2)).toBe(LEVELS);
  expect(levelAt(0, 0)).toBe(0);
  expect(levelAt(DRAWING_WIDTH, DRAWING_HEIGHT)).toBe(0);
});

test("at rest, every line is drawn once on the paper, with the mark's strengths over it", () => {
  const paths = drawLevels(lines);

  expect(paths).toHaveLength(LEVELS + 1);
  expect(paths[0]?.match(/M/g)).toHaveLength(lines.rows);
  expect(paths.slice(1).every(Boolean)).toBe(true);
});

test("a ripple moves the lines near the pointer and leaves far lines alone", () => {
  const ripple = { x: 300, y: 300, strength: 1, time: 0 };
  const near = [0, 5, 10, 20].map((step) => Math.abs(rippleOffset(ripple, 300 + step, 300)));

  expect(Math.max(...near)).toBeGreaterThan(1);
  expect(rippleOffset(ripple, 1200, 800)).toBe(0);
  expect(rippleOffset({ ...ripple, strength: 0 }, 300, 300)).toBe(0);

  const still = drawLevels(lines);
  const rippled = drawLevels(lines, { wake: ripple, drops: [] });

  expect(rippled[0]).not.toBe(still[0]);
  // The last line is far below the pointer: unchanged.
  expect(rippled[0]?.split("M").at(-1)).toBe(still[0]?.split("M").at(-1));
});

test("the ripple grows with the pointer's travel and dies away when it stops", () => {
  expect(excite(0, 50)).toBeGreaterThan(0);
  expect(excite(0, 100)).toBeGreaterThan(excite(0, 50));
  expect(excite(0.9, 10_000)).toBe(1);

  expect(settle(1, 100)).toBeLessThan(1);
  expect(settle(1, 0)).toBe(1);
  expect(settle(1, 5000)).toBeLessThan(STILL);
});

test("a pointer maps into the drawing as it is cropped to cover its box", () => {
  // Same shape as the drawing: the box's centre is the drawing's centre.
  expect(toDrawing(640, 410, 1280, 820)).toEqual([640, 410]);

  // Twice as wide: the drawing fills the width and loses some top and bottom.
  const [x, y] = toDrawing(0, 820 / 2, 2560, 820);

  expect(x).toBeCloseTo(0);
  expect(y).toBeCloseTo(DRAWING_HEIGHT / 2);

  const [, top] = toDrawing(0, 0, 2560, 820);

  expect(top).toBeGreaterThan(0);
});

test("a click starts a strong ripple at its point that dies away", () => {
  const drop = { x: 640, y: 410, age: 0 };

  const strongest = (age: number) => {
    let most = 0;

    for (let distance = 0; distance < 400; distance += 2) {
      most = Math.max(most, Math.abs(dropOffset({ ...drop, age }, 640 + distance, 410)));
    }

    return most;
  };

  // Stronger than the pointer's own ripple at full strength.
  expect(strongest(0)).toBeGreaterThan(
    Math.abs(rippleOffset({ x: 640, y: 410, strength: 1, time: 0 }, 640, 410)),
  );
  expect(strongest(1)).toBeLessThan(strongest(0.2));
  expect(strongest(DROP_LIFE + 0.1)).toBe(0);
  expect(dropOffset(drop, 0, 0)).toBe(0);
});

test("the waves add up: the pointer's ripple and every running ring", () => {
  const wake = { x: 300, y: 300, strength: 1, time: 0 };
  const drop = { x: 300, y: 300, age: 0.1 };
  const at = [330, 300] as const;

  expect(waveOffset({ wake, drops: [drop, drop] }, ...at)).toBeCloseTo(
    rippleOffset(wake, ...at) + 2 * dropOffset(drop, ...at),
  );
  expect(waveOffset({ drops: [] }, ...at)).toBe(0);
});

test("the pointer's light eases in and out instead of popping", () => {
  expect(follow(0, 1, 0)).toBe(0);
  expect(follow(0, 1, 100)).toBeGreaterThan(0);
  expect(follow(0, 1, 100)).toBeLessThan(1);
  expect(follow(0, 1, 5000)).toBeCloseTo(1);
  expect(follow(1, 0, 5000)).toBeCloseTo(0);
});

test("the pointer's light draws only the lines near it, with the mark's parts apart", () => {
  const [paper, mark] = drawLight(lines, [DRAWING_WIDTH / 2 - 300, DRAWING_HEIGHT / 2], 140);
  const [whole] = drawLevels(lines);
  const xs = [...paper.matchAll(/[ML](\d+),/g)].map(([, x]) => Number(x));

  // A small window of the drawing: a fraction of its size, every point within the light's reach.
  expect(paper.length).toBeLessThan((whole?.length ?? 0) / 10);
  expect(Math.min(...xs)).toBeGreaterThanOrEqual(DRAWING_WIDTH / 2 - 300 - 146);
  expect(Math.max(...xs)).toBeLessThanOrEqual(DRAWING_WIDTH / 2 - 300 + 146);
  // Over the mark's solid edge, so the mark has lines of its own in the light.
  expect(mark).toContain("M");

  // Far in a corner, the light finds only paper.
  const [cornerPaper, cornerMark] = drawLight(lines, [0, 0], 140);

  expect(cornerPaper).toContain("M");
  expect(cornerMark).toBe("");
});
