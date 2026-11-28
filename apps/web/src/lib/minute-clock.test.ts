import { describe, expect, test } from "bun:test";
import { createMinuteClock } from "./minute-clock.ts";

/** Fake timers: the time is set by hand, and `fire` runs the interval once. */
function fakeTimers(start: number) {
  let time = start;
  let run: (() => void) | null = null;
  let started = 0;
  let stopped = 0;

  return {
    timers: {
      now: () => time,
      every: (tick: () => void, ms: number) => {
        expect(ms).toBe(60_000);
        run = tick;
        started += 1;

        return () => {
          run = null;
          stopped += 1;
        };
      },
    },
    set: (next: number) => {
      time = next;
    },
    fire: () => run?.(),
    counts: () => ({ started, stopped, running: run !== null }),
  };
}

describe("createMinuteClock", () => {
  test("ticks only while something reads it, with one timer for every reader", () => {
    const fake = fakeTimers(1_000);
    const clock = createMinuteClock(fake.timers);

    expect(fake.counts()).toEqual({ started: 0, stopped: 0, running: false });

    const stopOne = clock.subscribe(() => {});
    const stopTwo = clock.subscribe(() => {});

    expect(fake.counts()).toEqual({ started: 1, stopped: 0, running: true });

    stopOne();
    expect(fake.counts().running).toBe(true);

    stopTwo();
    expect(fake.counts()).toEqual({ started: 1, stopped: 1, running: false });
  });

  test("every reader sees the new time on a tick, and the time does not move between ticks", () => {
    const fake = fakeTimers(1_000);
    const clock = createMinuteClock(fake.timers);
    const seen: number[] = [];
    const stop = clock.subscribe(() => seen.push(clock.read()));

    fake.set(30_000);
    expect(clock.read()).toBe(1_000);

    fake.set(61_000);
    fake.fire();
    expect(seen).toEqual([61_000]);
    expect(clock.read()).toBe(61_000);

    stop();
  });

  test("a new first reader starts from the time now, not the last tick", () => {
    const fake = fakeTimers(1_000);
    const clock = createMinuteClock(fake.timers);

    clock.subscribe(() => {})();
    fake.set(500_000);
    clock.subscribe(() => {});

    expect(clock.read()).toBe(500_000);
  });
});
