import { describe, expect, test } from "bun:test";
import { linePath, nearestPoint, pointPositions, type ScoreHistoryPoint } from "./score-history";

const point = (day: string, percent: number | null): ScoreHistoryPoint => ({
  day,
  percent,
  met: 0,
  scored: 0,
});

describe("score history geometry", () => {
  test("points sit along x by their date, so missing days stay as space", () => {
    const xs = pointPositions([
      point("2026-11-01", 40),
      point("2026-11-02", 50),
      point("2026-11-05", 70),
    ]);

    expect(xs).toEqual([0, 25, 100]);
  });

  test("a single day sits at the right edge", () => {
    expect(pointPositions([point("2026-11-01", 40)])).toEqual([100]);
  });

  test("the line breaks at a day with nothing scored, and y runs from 100 at 0%", () => {
    const points = [
      point("2026-11-01", 0),
      point("2026-11-02", null),
      point("2026-11-03", 100),
      point("2026-11-04", 50),
    ];

    expect(linePath(points, pointPositions(points))).toBe("M0.00 100.00M66.67 0.00L100.00 50.00");
  });

  test("the nearest point skips days without a score", () => {
    const points = [point("2026-11-01", 10), point("2026-11-02", null), point("2026-11-03", 30)];
    const xs = pointPositions(points);

    expect(nearestPoint(points, xs, 49)).toBe(0);
    expect(nearestPoint(points, xs, 51)).toBe(2);
    expect(nearestPoint([point("2026-11-01", null)], [100], 50)).toBe(-1);
  });
});
