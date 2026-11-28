import { describe, expect, it } from "bun:test";
import { edgeEnds, entryPoint, exitPoint } from "./edge-path";

const box = (x: number, y: number) => ({ x, y, width: 300, height: 100 });

describe("edgeEnds", () => {
  it("drops straight between two cards in one column, with the least bend", () => {
    const ends = edgeEnds(box(0, 0), box(0, 200));

    expect(ends.start).toEqual({ x: 150, y: 100 });
    expect(ends.end).toEqual({ x: 150, y: 200 });
    expect(ends.curvature).toBeCloseTo(24 / 100);
  });

  it("spreads the ends along the borders toward the other card", () => {
    const start = exitPoint(box(0, 0), box(400, 200));
    const end = entryPoint(box(400, 200), box(0, 0));

    expect(start.x).toBeGreaterThan(150);
    expect(start.x).toBeLessThanOrEqual(300);
    expect(end.x).toBeLessThan(550);
    expect(end.x).toBeGreaterThanOrEqual(400);
  });

  it("caps the reach at 72", () => {
    const ends = edgeEnds(box(0, 0), box(2000, 200));

    expect(ends.curvature).toBeCloseTo(72 / 100);
  });

  it("leaves from the bottom centre when the target is not below", () => {
    expect(exitPoint(box(0, 200), box(0, 0))).toEqual({ x: 150, y: 300 });
    expect(entryPoint(box(0, 0), box(0, 200))).toEqual({ x: 150, y: 0 });
  });
});
