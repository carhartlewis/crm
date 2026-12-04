import { describe, expect, test } from "bun:test";
import { clampInterval, type CycleOutcome, createScheduler, type Timers } from "./scheduler.ts";

/** Timers that run only when the test fires them. */
function manualTimers() {
  const pending = new Map<number, { run: () => void; ms: number }>();
  let next = 0;

  const timers: Timers = {
    set: (run, ms) => {
      next += 1;

      const id = next;

      pending.set(id, { run, ms });

      return () => pending.delete(id);
    },
  };

  return {
    timers,
    waits: () => [...pending.values()].map((entry) => entry.ms),
    fire: () => {
      const [id, entry] = [...pending.entries()][0] ?? [];

      if (id === undefined || !entry) throw new Error("No timer is waiting.");

      pending.delete(id);
      entry.run();
    },
  };
}

function scheduler(outcomes: CycleOutcome[]) {
  const runs: string[] = [];
  const clock = manualTimers();
  let ids = 0;

  const schedule = createScheduler({
    runCycle: async (runId) => {
      runs.push(runId);

      return outcomes.shift() ?? { next: "after", seconds: 3600 };
    },
    newRunId: () => {
      ids += 1;

      return `run-${ids}`;
    },
    timers: clock.timers,
  });

  return { schedule, runs, clock };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the check-in schedule", () => {
  test("checks in at start, then after the API's interval with a new run id", async () => {
    const { schedule, runs, clock } = scheduler([{ next: "after", seconds: 1800 }]);

    await schedule.start();

    expect(runs).toEqual(["run-1"]);
    expect(clock.waits()).toEqual([1_800_000]);

    clock.fire();
    await settle();

    expect(runs).toEqual(["run-1", "run-2"]);
  });

  test("a failed delivery retries the same run id, then falls back to the hour", async () => {
    const { schedule, runs, clock } = scheduler([
      { next: "retry" },
      { next: "retry" },
      { next: "retry" },
      { next: "retry" },
    ]);

    await schedule.start();
    expect(clock.waits()).toEqual([60_000]);

    for (const wait of [300_000, 900_000, 3_600_000]) {
      clock.fire();
      // oxlint-disable-next-line no-await-in-loop -- one retry after another.
      await settle();
      expect(clock.waits()).toEqual([wait]);
    }

    expect(runs).toEqual(["run-1", "run-1", "run-1", "run-1"]);
  });

  test("signed out stops; Check now starts again", async () => {
    const { schedule, runs, clock } = scheduler([{ next: "stop" }]);

    await schedule.start();
    expect(clock.waits()).toEqual([]);

    await schedule.checkNow();
    expect(runs).toEqual(["run-1", "run-2"]);
    expect(clock.waits()).toEqual([3_600_000]);
  });

  test("the API's interval is bounded", () => {
    expect(clampInterval(1)).toBe(60);
    expect(clampInterval(10 * 86_400)).toBe(86_400);
    expect(clampInterval(Number.NaN)).toBe(3600);
  });
});
