import { describe, expect, test } from "bun:test";
import { scheduleIdle } from "@comp/ui/lib/when-idle";

function timers() {
  const pending = new Map<number, () => void>();
  let next = 0;

  return {
    pending,
    setTimeout: (run: () => void) => {
      next += 1;
      pending.set(next, run);

      return next;
    },
    clearTimeout: (handle: number) => void pending.delete(handle),
  };
}

describe("scheduleIdle", () => {
  test("waits for the browser to be idle where it can", () => {
    const idle = new Map<number, () => void>();
    const fallback = timers();

    const scheduler = {
      ...fallback,
      requestIdleCallback: (run: () => void) => {
        idle.set(1, run);

        return 1;
      },
      cancelIdleCallback: (handle: number) => void idle.delete(handle),
    };

    let runs = 0;

    scheduleIdle(() => runs++, scheduler);

    expect(idle.size).toBe(1);
    expect(fallback.pending.size).toBe(0);

    idle.get(1)?.();

    expect(runs).toBe(1);
  });

  test("falls back to a timer without requestIdleCallback, as in Safari", () => {
    const fallback = timers();
    let runs = 0;

    scheduleIdle(() => runs++, fallback);

    expect(fallback.pending.size).toBe(1);

    for (const run of fallback.pending.values()) run();

    expect(runs).toBe(1);
  });

  test("cancels either way", () => {
    const fallback = timers();

    const cancel = scheduleIdle(() => {}, fallback);

    cancel();

    expect(fallback.pending.size).toBe(0);
  });
});
