import {
  CHECK_IN_RETRY_DELAYS_MS,
  NEXT_CHECK_IN_FALLBACK_SECONDS,
  NEXT_CHECK_IN_MAX_SECONDS,
  NEXT_CHECK_IN_MIN_SECONDS,
} from "../shared/constants.ts";

/**
 * When the agent checks in: once at start, then after the interval the API answers (clamped),
 * and after a network failure or a 5xx the same check-in again, with its run id, after each of
 * `CHECK_IN_RETRY_DELAYS_MS`. One cycle runs at a time; Check now replaces the wait.
 */

export type CycleOutcome =
  | { readonly next: "after"; readonly seconds: number }
  | { readonly next: "retry" }
  /** Signed out: nothing to check in until the next sign-in. */
  | { readonly next: "stop" };

/** Starts a timer and answers the function that cancels it. */
export interface Timers {
  readonly set: (run: () => void, ms: number) => () => void;
}

export const realTimers: Timers = {
  set: (run, ms) => {
    const handle = setTimeout(run, ms);

    return () => clearTimeout(handle);
  },
};

/** The API's interval, bounded so a broken answer can neither spin the agent nor stall it. */
export function clampInterval(seconds: number) {
  if (!Number.isFinite(seconds)) return NEXT_CHECK_IN_FALLBACK_SECONDS;

  return Math.min(NEXT_CHECK_IN_MAX_SECONDS, Math.max(NEXT_CHECK_IN_MIN_SECONDS, seconds));
}

export function createScheduler(deps: {
  readonly runCycle: (runId: string) => Promise<CycleOutcome>;
  readonly newRunId: () => string;
  readonly timers?: Timers;
}) {
  const timers = deps.timers ?? realTimers;
  let cancel: (() => void) | null = null;
  let running: Promise<void> | null = null;
  let stopped = true;

  const wait = (ms: number, run: () => void) => {
    cancel?.();

    cancel = timers.set(() => {
      cancel = null;
      run();
    }, ms);
  };

  const cycle = (runId: string, attempt: number): Promise<void> => {
    if (running) return running;

    running = (async () => {
      let outcome: CycleOutcome;

      try {
        outcome = await deps.runCycle(runId);
      } catch {
        outcome = { next: "retry" };
      }

      running = null;

      if (stopped || outcome.next === "stop") return;

      const delay = CHECK_IN_RETRY_DELAYS_MS[attempt];

      if (outcome.next === "retry" && delay !== undefined) {
        wait(delay, () => void cycle(runId, attempt + 1));

        return;
      }

      const seconds =
        outcome.next === "after" ? clampInterval(outcome.seconds) : NEXT_CHECK_IN_FALLBACK_SECONDS;

      wait(seconds * 1000, () => void cycle(deps.newRunId(), 0));
    })();

    return running;
  };

  return {
    /** Starts checking in now, and keeps going until `stop`. */
    start: () => {
      stopped = false;

      return cycle(deps.newRunId(), 0);
    },
    /** A new check-in now, in place of the wait; the cycle that runs already answers instead. */
    checkNow: () => {
      stopped = false;

      cancel?.();
      cancel = null;

      return cycle(deps.newRunId(), 0);
    },
    stop: () => {
      stopped = true;

      cancel?.();
      cancel = null;
    },
  };
}
