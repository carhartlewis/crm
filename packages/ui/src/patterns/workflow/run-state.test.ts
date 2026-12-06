import { describe, expect, it } from "bun:test";
import {
  formatElapsed,
  formatIn,
  isLive,
  RUN_EMPHASIS,
  RUN_STATE,
  runDetail,
  runWord,
} from "./run-state";
import { NODE_RUN_STATES } from "./types";

describe("RUN_STATE", () => {
  it("gives every state a word and an emphasis", () => {
    for (const state of NODE_RUN_STATES) {
      const meta = RUN_STATE[state];

      expect(meta.word.length).toBeGreaterThan(0);
      expect(RUN_EMPHASIS[meta.emphasis]).toBeDefined();
    }
  });

  it("gives every state but Not run a mark", () => {
    for (const state of NODE_RUN_STATES) {
      if (state === "not_run") expect(RUN_STATE[state].icon).toBeNull();
      else expect(RUN_STATE[state].icon).not.toBeNull();
    }
  });

  it("uses a different icon shape for failed and outcome unknown", () => {
    expect(RUN_STATE.failed.icon).not.toBe(RUN_STATE.outcome_unknown.icon);
  });

  it("gives every word to only one state, except the two live states that both say Running", () => {
    const words = NODE_RUN_STATES.filter((state) => state !== "each_running").map(
      (state) => RUN_STATE[state].word,
    );

    expect(new Set(words).size).toBe(words.length);
  });

  it("fades only a canceled card", () => {
    expect(NODE_RUN_STATES.filter((state) => RUN_STATE[state].faded)).toEqual(["canceled"]);
  });

  it("uses no colour token in its classes", () => {
    for (const className of Object.values(RUN_EMPHASIS))
      expect(className).not.toMatch(/destructive|success|chart-|brand|warning|status-/);
  });
});

describe("runWord", () => {
  it("adds the detail to the word", () => {
    expect(runWord("queued", { queuePosition: 2 })).toBe("Queued · #2");
    expect(runWord("queued")).toBe("Queued");
    expect(runWord("waiting", { resumesInMs: 2 * 86_400_000 })).toBe("Resumes in 2d");
    // What the step waits for says more than its timer.
    expect(runWord("waiting", { resumesInMs: 86_400_000, waitingFor: "Needs sign-in" })).toBe(
      "Needs sign-in",
    );
    expect(runWord("running", { elapsedMs: 12_400 })).toBe("Running · 12s");
    expect(runWord("agent_working", { elapsedMs: 125_000 })).toBe("Working · 2m");
    expect(runWord("each_running", { items: { succeeded: 100, failed: 20, total: 480 } })).toBe(
      "120 of 480",
    );
    expect(runWord("succeeded", { durationMs: 900 })).toBe("Succeeded · 900ms");
    expect(runWord("succeeded", { durationMs: 4300 })).toBe("Succeeded · 4.3s");
    expect(runWord("failed", { durationMs: 900 })).toBe("Failed");
    expect(runWord("outcome_unknown")).toBe("May have changed");
    expect(runWord("canceled")).toBe("Canceled");
    expect(runWord("not_run")).toBe("Not run");
  });
});

describe("formatting", () => {
  it("writes an elapsed time in whole units", () => {
    expect(formatElapsed(-5)).toBe("0s");
    expect(formatElapsed(59_999)).toBe("59s");
    expect(formatElapsed(60_000)).toBe("1m");
    expect(formatElapsed(3_600_000)).toBe("1h");
    expect(formatElapsed(3_900_000)).toBe("1h 5m");
  });

  it("writes a time to come in its largest unit, rounded up", () => {
    expect(formatIn(40_000)).toBe("40s");
    expect(formatIn(61_000)).toBe("2m");
    expect(formatIn(3 * 3_600_000)).toBe("3h");
    expect(formatIn(25 * 3_600_000)).toBe("2d");
  });
});

describe("runDetail", () => {
  const T0 = Date.parse("2026-11-28T09:00:00.000Z");

  it("ticks a live step from its start and measures a finished one", () => {
    expect(
      runDetail(
        { state: "running", startedAt: new Date(T0).toISOString(), finishedAt: null },
        T0 + 12_000,
      ).elapsedMs,
    ).toBe(12_000);

    expect(
      runDetail(
        {
          state: "succeeded",
          startedAt: new Date(T0).toISOString(),
          finishedAt: new Date(T0 + 900).toISOString(),
        },
        T0 + 99_000,
      ),
    ).toMatchObject({ durationMs: 900, elapsedMs: undefined });
  });

  it("leaves the elapsed time out before the clock has a value", () => {
    expect(
      runDetail({ state: "running", startedAt: new Date(T0).toISOString(), finishedAt: null }, 0)
        .elapsedMs,
    ).toBeUndefined();
  });

  it("counts down to a waiting step's resume", () => {
    expect(
      runDetail(
        {
          state: "waiting",
          startedAt: null,
          finishedAt: null,
          resumesAt: new Date(T0 + 60_000).toISOString(),
        },
        T0,
      ).resumesInMs,
    ).toBe(60_000);
  });

  it("knows which states are live", () => {
    expect(isLive("running")).toBe(true);
    expect(isLive("agent_working")).toBe(true);
    expect(isLive("each_running")).toBe(true);
    expect(isLive("queued")).toBe(false);
  });
});
