import { useSyncExternalStore } from "react";

// One shared 1-second clock for every elapsed time in the editor (spec 8.1),
// read with `useSyncExternalStore`, not a timer per node. The timer runs only
// while something reads the clock. Before the first subscription, and on the
// server, the clock reads 0, and a word with an elapsed time leaves it out.

export type ClockTimers = {
  now: () => number;
  every: (run: () => void, ms: number) => () => void;
};

export type SecondClock = {
  subscribe: (listener: () => void) => () => void;
  read: () => number;
};

/** A clock that ticks each second while it has listeners. Tests pass their own timers. */
export function createSecondClock(timers: ClockTimers): SecondClock {
  const listeners = new Set<() => void>();
  let value = 0;
  let stop: (() => void) | null = null;

  const tick = () => {
    value = timers.now();

    for (const listener of listeners) listener();
  };

  return {
    subscribe(listener) {
      listeners.add(listener);

      if (!stop) {
        value = timers.now();
        stop = timers.every(tick, 1000);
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

const browserClock = createSecondClock({
  now: () => Date.now(),
  every: (run, ms) => {
    const id = setInterval(run, ms);

    return () => clearInterval(id);
  },
});

const idle = () => () => {};

/** The shared clock's time in ms, updated each second. With `live` false it reads 0 and never ticks. */
export function useSecondClock(live = true): number {
  return useSyncExternalStore(
    live ? browserClock.subscribe : idle,
    live ? browserClock.read : () => 0,
    () => 0,
  );
}
