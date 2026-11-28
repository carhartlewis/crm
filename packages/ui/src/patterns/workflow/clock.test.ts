import { describe, expect, it } from "bun:test";
import { createSecondClock } from "./clock";

function fakeTimers() {
  let now = 1000;
  let running: (() => void) | null = null;
  let started = 0;

  return {
    timers: {
      now: () => now,
      every: (run: () => void) => {
        running = run;
        started += 1;

        return () => {
          running = null;
        };
      },
    },
    advance(ms: number) {
      now += ms;
      running?.();
    },
    get running() {
      return running !== null;
    },
    get started() {
      return started;
    },
  };
}

describe("createSecondClock", () => {
  it("reads 0 until something subscribes", () => {
    const fake = fakeTimers();
    const clock = createSecondClock(fake.timers);

    expect(clock.read()).toBe(0);
    expect(fake.running).toBe(false);
  });

  it("runs one timer for every listener and tells each of them", () => {
    const fake = fakeTimers();
    const clock = createSecondClock(fake.timers);
    const heard: number[] = [];

    clock.subscribe(() => heard.push(1));
    clock.subscribe(() => heard.push(2));

    expect(clock.read()).toBe(1000);
    expect(fake.started).toBe(1);

    fake.advance(1000);

    expect(clock.read()).toBe(2000);
    expect(heard).toEqual([1, 2]);
  });

  it("stops the timer when the last listener leaves", () => {
    const fake = fakeTimers();
    const clock = createSecondClock(fake.timers);
    const first = clock.subscribe(() => {});
    const second = clock.subscribe(() => {});

    first();
    expect(fake.running).toBe(true);

    second();
    expect(fake.running).toBe(false);
  });
});
