import { describe, expect, it } from "bun:test";

import {
  axisTicks,
  formatQueue,
  formatSpan,
  formatTick,
  headerText,
  layoutTimeline,
  placeBar,
  queueLabel,
  queueSentence,
  sortRows,
  tickStep,
} from "./timeline";
import type { WorkflowRunTimeline, WorkflowTimelineRow } from "./types";

const T0 = Date.parse("2026-06-01T09:00:00.000Z");

const at = (ms: number) => new Date(T0 + ms).toISOString();

const row = (
  id: string,
  state: WorkflowTimelineRow["state"],
  start: number | null,
  end: number | null,
  kind: WorkflowTimelineRow["kind"] = "step",
): WorkflowTimelineRow => ({
  id,
  kind,
  name: id,
  state,
  startedAt: start === null ? null : at(start),
  finishedAt: end === null ? null : at(end),
});

const finished: WorkflowRunTimeline = {
  queuedAt: null,
  queue: null,
  startedAt: at(0),
  finishedAt: at(4000),
  running: false,
  rows: [
    row("trigger", "succeeded", 0, 0, "trigger"),
    row("left", "succeeded", 100, 3100),
    row("right", "succeeded", 120, 1120),
    row("join", "succeeded", 3200, 4000),
  ],
};

describe("layoutTimeline", () => {
  it("places each bar on an axis that ends with the run", () => {
    const layout = layoutTimeline(finished, 0);

    expect(layout.axisMs).toBe(4000);
    expect(layout.totalMs).toBe(4000);

    const left = layout.bars.find((bar) => bar.row.id === "left");

    expect(left?.start).toBeCloseTo(0.025);
    expect(left?.width).toBeCloseTo(0.75);
    expect(left?.durationMs).toBe(3000);
  });

  it("lets steps that ran side by side overlap", () => {
    const layout = layoutTimeline(finished, 0);
    const left = layout.bars.find((bar) => bar.row.id === "left");
    const right = layout.bars.find((bar) => bar.row.id === "right");

    expect(right!.start).toBeLessThan(left!.start + left!.width);
  });

  it("marks the trigger at the start and puts it first", () => {
    const layout = layoutTimeline({ ...finished, rows: finished.rows.toReversed() }, 0);

    expect(layout.bars[0]?.mark).toBe("marker");
    expect(layout.bars[0]?.start).toBe(0);
  });

  it("ticks from 0 at round gaps, at most five of them", () => {
    const layout = layoutTimeline(finished, 0);

    expect(layout.ticks.map((tick) => tick.label)).toEqual(["0s", "1s", "2s", "3s", "4s"]);
  });

  it("grows a running step to now and reaches past it on a round axis", () => {
    const running: WorkflowRunTimeline = {
      queuedAt: null,
      queue: null,
      startedAt: at(0),
      finishedAt: null,
      running: true,
      rows: [
        row("trigger", "succeeded", 0, 0, "trigger"),
        row("slow", "running", 50, null),
        row("later", "queued", null, null),
      ],
    };

    const early = layoutTimeline(running, T0 + 1000);
    const late = layoutTimeline(running, T0 + 3000);

    const grown = (layout: typeof early) => layout.bars.find((bar) => bar.row.id === "slow")!;

    expect(grown(early).durationMs).toBe(950);
    expect(grown(late).durationMs).toBe(2950);
    expect(late.axisMs).toBeGreaterThan(3000);
    expect(late.axisMs % 1000).toBe(0);
    expect(late.bars.find((bar) => bar.row.id === "later")?.mark).toBe("none");
  });

  it("ignores the clock once the run has finished", () => {
    expect(layoutTimeline(finished, T0 + 999_999)).toEqual(layoutTimeline(finished, 0));
  });

  it("gives a run of instant steps a scale, and a run that has not started no bars", () => {
    const instant: WorkflowRunTimeline = {
      queuedAt: null,
      queue: null,
      startedAt: at(0),
      finishedAt: at(10),
      running: false,
      rows: [row("a", "succeeded", 0, 10)],
    };

    expect(layoutTimeline(instant, 0).axisMs).toBe(200);

    const none = layoutTimeline(
      {
        queuedAt: null,
        queue: null,
        startedAt: null,
        finishedAt: null,
        running: false,
        rows: [row("a", "queued", null, null)],
      },
      0,
    );

    expect(none.ticks).toEqual([]);
    expect(none.bars[0]?.mark).toBe("none");
  });
});

describe("sortRows", () => {
  it("orders by start, keeps unstarted steps after in their own order", () => {
    const sorted = sortRows([
      row("c", "queued", null, null),
      row("b", "succeeded", 200, 300),
      row("d", "canceled", null, null),
      row("a", "succeeded", 100, 150),
      row("trigger", "succeeded", 0, 0, "trigger"),
    ]);

    expect(sorted.map((item) => item.id)).toEqual(["trigger", "a", "b", "c", "d"]);
  });
});

describe("formatting", () => {
  it("writes spans and ticks", () => {
    expect(formatSpan(40)).toBe("40ms");
    expect(formatSpan(4300)).toBe("4.3s");
    expect(formatSpan(65_000)).toBe("1m 5s");
    expect(formatTick(0)).toBe("0s");
    expect(formatTick(500)).toBe("0.5s");
    expect(formatTick(2000)).toBe("2s");
    expect(formatTick(60_000)).toBe("1m");
    expect(formatTick(90_000)).toBe("1m 30s");
  });

  it("picks the smallest tick gap that leaves five gaps or fewer", () => {
    expect(tickStep(1000)).toBe(200);
    expect(tickStep(4000)).toBe(1000);
    expect(tickStep(105_000)).toBe(30_000);
  });
});

describe("a run that lasts hours or days", () => {
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;

  it("writes hours and days, not thousands of minutes", () => {
    expect(formatSpan(1479 * 60_000 + 53_000)).toBe("1d");
    expect(formatSpan(26 * HOUR + 5 * 60_000)).toBe("1d 2h");
    expect(formatSpan(2 * HOUR + 5 * 60_000)).toBe("2h 5m");
    expect(formatSpan(3 * HOUR)).toBe("3h");
    expect(formatTick(6 * HOUR)).toBe("6h");
    expect(formatTick(DAY)).toBe("1d");
    expect(formatTick(DAY + 12 * HOUR)).toBe("1d 12h");
  });

  it("keeps the axis to six labels or fewer, however long the run", () => {
    for (const total of [25 * HOUR, 3 * DAY, 20 * DAY, 400 * DAY]) {
      const step = tickStep(total * 1.1);
      const ticks = axisTicks(Math.ceil((total * 1.1) / step) * step, step);

      expect(ticks.length).toBeLessThanOrEqual(6);
    }
  });

  it("grows a waiting step's bar from its last try to now, with what it waits for", () => {
    const layout = layoutTimeline(
      {
        queuedAt: null,
        queue: null,
        startedAt: at(0),
        finishedAt: null,
        running: true,
        rows: [{ ...row("capture", "waiting", DAY, DAY + 15), note: "Needs sign-in" }],
      },
      T0 + DAY + 40 * 60_000,
    );

    const bar = layout.bars[0];

    expect(bar).toMatchObject({ mark: "bar", open: true });
    expect(bar?.row.note).toBe("Needs sign-in");
    expect(layout.ticks.every((tick) => !tick.label.includes("m"))).toBe(true);
  });
});

const queuedRun = (
  queuedMs: number,
  startMs: number | null,
  extra: Partial<WorkflowRunTimeline> = {},
): WorkflowRunTimeline => ({
  queuedAt: at(queuedMs),
  queue: null,
  startedAt: startMs === null ? null : at(startMs),
  finishedAt: startMs === null ? null : at(startMs + 4000),
  running: false,
  rows: [
    row("trigger", "succeeded", startMs, startMs, "trigger"),
    row(
      "a",
      "succeeded",
      startMs === null ? null : startMs + 100,
      startMs === null ? null : startMs + 4000,
    ),
  ],
  ...extra,
});

describe("queue band", () => {
  it("has no band without a queuedAt", () => {
    expect(layoutTimeline(finished, 0).queue).toBeNull();
  });

  it("measures the wait from queuedAt to startedAt and keeps the run axis from startedAt", () => {
    const layout = layoutTimeline(queuedRun(-15_000, 0), 0);

    expect(layout.queue).toEqual({
      ms: 15_000,
      waiting: false,
      label: "0–15s",
      reason: null,
      ahead: null,
    });
    expect(layout.axisMs).toBe(4000);
    expect(layout.ticks[0]).toMatchObject({ ms: 0, label: "0s" });
    expect(layout.bars.find((bar) => bar.row.id === "a")?.startMs).toBe(100);
  });

  it("shows the band however short the wait is", () => {
    const layout = layoutTimeline(queuedRun(-300, 0), 0);

    expect(layout.queue?.ms).toBe(300);
    expect(layout.queue?.label).toBe("0–300ms");
  });

  it("grows the wait with the clock while the run has not started, and carries the reason", () => {
    const waiting = queuedRun(0, null, {
      running: true,
      queue: { reason: "workspace_limit", ahead: 3 },
    });

    const early = layoutTimeline(waiting, T0 + 10_000);
    const late = layoutTimeline(waiting, T0 + 42_000);

    expect(early.queue).toMatchObject({
      ms: 10_000,
      waiting: true,
      reason: "workspace_limit",
      ahead: 3,
    });
    expect(late.queue?.ms).toBe(42_000);
    expect(late.queue?.label).toBe("0–42s");
    expect(late.ticks).toEqual([]);
  });

  it("stops growing once the run started, and drops the reason", () => {
    const started = queuedRun(0, 5000, {
      running: true,
      finishedAt: null,
      queue: { reason: "all_slots_busy", ahead: null },
    });

    expect(layoutTimeline(started, T0 + 60_000).queue).toMatchObject({
      ms: 5000,
      waiting: false,
      reason: null,
    });
  });

  it("never goes below 0 when the clock is behind queuedAt", () => {
    const waiting = queuedRun(10_000, null, { running: true });

    expect(layoutTimeline(waiting, T0).queue?.ms).toBe(0);
  });

  it("flags a step with no end of its own as open only while the run goes", () => {
    const running: WorkflowRunTimeline = {
      ...finished,
      finishedAt: null,
      running: true,
      rows: [row("trigger", "succeeded", 0, 0, "trigger"), row("slow", "running", 50, null)],
    };

    expect(layoutTimeline(running, T0 + 1000).bars[1]?.open).toBe(true);
    expect(layoutTimeline(finished, 0).bars[1]?.open).toBe(false);
  });
});

describe("queue words", () => {
  it("writes a wait to the second, and in ms under one second", () => {
    expect(formatQueue(0)).toBe("0ms");
    expect(formatQueue(300)).toBe("300ms");
    expect(formatQueue(15_200)).toBe("15s");
    expect(formatQueue(59_600)).toBe("1m");
    expect(formatQueue(130_000)).toBe("2m 10s");
    expect(formatQueue(180_000)).toBe("3m");
    expect(formatQueue(3_900_000)).toBe("1h 5m");
    expect(formatQueue(7_200_000)).toBe("2h");
    expect(queueLabel(15_000)).toBe("0–15s");
  });

  const words = {
    reason: {
      workspace_limit: "Workspace limit",
      all_slots_busy: "All run slots are busy",
    },
    ahead: (runs: number) => `${runs} ${runs === 1 ? "run" : "runs"} ahead`,
  };

  it("adds the runs ahead only when there is a count", () => {
    expect(queueSentence({ reason: "workspace_limit", ahead: 3 }, words)).toBe(
      "Workspace limit · 3 runs ahead",
    );
    expect(queueSentence({ reason: "workspace_limit", ahead: 1 }, words)).toBe(
      "Workspace limit · 1 run ahead",
    );
    expect(queueSentence({ reason: "workspace_limit", ahead: null }, words)).toBe(
      "Workspace limit",
    );
    expect(queueSentence({ reason: "all_slots_busy", ahead: 0 }, words)).toBe(
      "All run slots are busy",
    );
  });
});

describe("axis helpers", () => {
  it("makes ticks with their ms, position and label", () => {
    expect(axisTicks(2000, 1000)).toEqual([
      { ms: 0, at: 0, label: "0s" },
      { ms: 1000, at: 0.5, label: "1s" },
      { ms: 2000, at: 1, label: "2s" },
    ]);
  });

  it("puts a bar's duration after it, before it when late and narrow, inside when late and wide", () => {
    expect(placeBar(0, 1000, 10_000).label).toBe("after");
    expect(placeBar(8000, 9000, 10_000).label).toBe("before");
    expect(placeBar(4000, 10_000, 10_000).label).toBe("inside");
    const clipped = placeBar(9000, 20_000, 10_000);

    expect(clipped.start).toBeCloseTo(0.9);
    expect(clipped.width).toBeCloseTo(0.1);
  });
});

describe("headerText", () => {
  const words = {
    total: (time: string) => `Total ${time}`,
    queued: (time: string) => `Queued ${time}`,
    totalQueued: (total: string, queued: string) => `Total ${total} · queued ${queued}`,
  };

  it("says the wait while queued, the total with the wait after, and the total alone with no queue", () => {
    const base: WorkflowRunTimeline = {
      queuedAt: at(0),
      queue: { reason: "workspace_limit", ahead: 1 },
      startedAt: null,
      finishedAt: null,
      running: true,
      rows: [row("trigger", "queued", null, null, "trigger")],
    };

    expect(headerText(layoutTimeline(base, T0 + 42_000), words)).toBe("Queued 42.0s");

    const done: WorkflowRunTimeline = {
      queuedAt: at(-15_000),
      queue: null,
      startedAt: at(0),
      finishedAt: at(9200),
      running: false,
      rows: [row("trigger", "succeeded", 0, 0, "trigger"), row("a", "succeeded", 0, 9200)],
    };

    expect(headerText(layoutTimeline(done, 0), words)).toBe("Total 9.2s · queued 15s");
    expect(headerText(layoutTimeline(finished, 0), words)).toBe("Total 4.0s");
  });
});
