import { describe, expect, test } from "bun:test";
import type { FrameworkScoreDay } from "./rows.ts";
import { scoreSeries } from "./score-history.ts";

const NOW = new Date("2026-12-03T12:00:00Z");

const day = (
  value: string,
  percent: number | null,
  framework_id = "frm_soc2",
): FrameworkScoreDay => ({
  workspace_id: "ws",
  framework_id,
  day: value,
  percent,
  met: 10,
  scored: 20,
});

describe("score history (spec 4.9)", () => {
  const rows = [
    day("2026-12-02", 70),
    day("2026-11-30", 64),
    day("2026-12-01", 66, "frm_iso"),
    day("2026-08-01", 10),
    day("2026-12-03", 71),
  ];

  test("the framework's days in the window, oldest first", () => {
    expect(scoreSeries(rows, "frm_soc2", NOW, null).map((point) => point.day)).toEqual([
      "2026-11-30",
      "2026-12-02",
      "2026-12-03",
    ]);
  });

  test("today's point is the live score, so the sheet agrees with the score above it", () => {
    const series = scoreSeries(rows, "frm_soc2", NOW, { percent: 76, met: 41, scored: 54 });

    expect(series.at(-1)).toEqual({ day: "2026-12-03", percent: 76, met: 41, scored: 54 });
    expect(series.filter((point) => point.day === "2026-12-03")).toHaveLength(1);
  });

  test("a day with nothing scored stays a gap, not 0", () => {
    const series = scoreSeries([day("2026-12-01", null)], "frm_soc2", NOW, null);

    expect(series[0]?.percent).toBeNull();
  });

  test("a shorter window drops older days", () => {
    expect(scoreSeries(rows, "frm_soc2", NOW, null, 2).map((point) => point.day)).toEqual([
      "2026-12-02",
      "2026-12-03",
    ]);
  });
});
