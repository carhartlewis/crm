import { useSyncExternalStore } from "react";

/**
 * One shared clock that ticks each minute while something reads it: for "2h ago", "Next: Mon
 * 09:00" and the week's failures in lists, which need no finer time. Read with
 * `useSyncExternalStore`, so render stays pure and every reader sees the same time.
 */
export interface MinuteClockTimers {
  readonly now: () => number;
  readonly every: (run: () => void, ms: number) => () => void;
}

export function createMinuteClock(timers: MinuteClockTimers) {
  const listeners = new Set<() => void>();
  let value = timers.now();
  let stop: (() => void) | null = null;

  const tick = () => {
    value = timers.now();

    for (const listener of listeners) listener();
  };

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);

      if (!stop) {
        value = timers.now();
        stop = timers.every(tick, 60_000);
      }

      return () => {
        listeners.delete(listener);

        if (listeners.size === 0 && stop) {
          stop();
          stop = null;
        }
      };
    },
    read: () => value,
  };
}

const browserClock = createMinuteClock({
  now: () => Date.now(),
  every: (run, ms) => {
    const id = setInterval(run, ms);

    return () => clearInterval(id);
  },
});

/** The time now, to the minute. */
export function useMinuteClock() {
  return useSyncExternalStore(browserClock.subscribe, browserClock.read, browserClock.read);
}
