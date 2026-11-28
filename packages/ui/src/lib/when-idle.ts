/** The idle API, where the browser has one (Safari doesn't), plus the timer to fall back on. */
export interface IdleScheduler<Timer> {
  readonly requestIdleCallback?: (run: () => void, options: { timeout: number }) => number;
  readonly cancelIdleCallback?: (handle: number) => void;
  readonly setTimeout: (run: () => void, ms: number) => Timer;
  readonly clearTimeout: (handle: Timer) => void;
}

/** How long a fallback waits: past the current frame and the burst of work that started it. */
const FALLBACK_MS = 200;

type BrowserTimer = ReturnType<typeof globalThis.setTimeout>;

/** The window's own scheduler, read when called so Safari (no requestIdleCallback) falls back. */
function browserScheduler(): IdleScheduler<BrowserTimer> {
  const timers: IdleScheduler<BrowserTimer> = {
    setTimeout: (run, ms) => globalThis.setTimeout(run, ms),
    clearTimeout: (handle) => globalThis.clearTimeout(handle),
  };

  if (!("requestIdleCallback" in globalThis)) return timers;

  return {
    ...timers,
    requestIdleCallback: (run, options) => globalThis.requestIdleCallback(run, options),
    cancelIdleCallback: (handle) => globalThis.cancelIdleCallback(handle),
  };
}

/**
 * Runs `work` through `scheduler` when it is idle, or after `timeout` ms at most. Without
 * requestIdleCallback, a short timer stands in. Returns the cancel, for effect cleanup.
 */
export function scheduleIdle<Timer>(
  work: () => void,
  scheduler: IdleScheduler<Timer>,
  timeout = 2_000,
): () => void {
  const { requestIdleCallback: request, cancelIdleCallback: cancel } = scheduler;

  if (request && cancel) {
    const handle = request(work, { timeout });

    return () => cancel(handle);
  }

  const timer = scheduler.setTimeout(work, FALLBACK_MS);

  return () => scheduler.clearTimeout(timer);
}

/**
 * Runs `work` when the browser is idle, or after `timeout` ms at most. Where there's no
 * requestIdleCallback (Safari), a short timer stands in. Returns the cancel, for effect cleanup.
 */
export function whenIdle(work: () => void, { timeout = 2_000 } = {}): () => void {
  return scheduleIdle(work, browserScheduler(), timeout);
}
