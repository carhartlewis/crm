/**
 * How often a pane showing the browser tells the worker someone watches, so the agent's cursor
 * and its cues play (ADR 0052, ADR 0065). The worker counts a pane as watching for 3 s.
 */
export const WATCHING_MS = 2000;

/** The document's visibility and an interval, injected so tests control them. */
export interface WatchingClock {
  hidden(): boolean;
  /** Runs `run` every `ms`; the returned function stops it. */
  every(run: () => void, ms: number): () => void;
}

const documentClock: WatchingClock = {
  hidden: () => globalThis.document?.hidden ?? false,
  every(run, ms) {
    const timer = setInterval(run, ms);

    return () => clearInterval(timer);
  },
};

/**
 * Says `watching` now and every 2 s while the document is visible, until the returned function is
 * called. A pane calls it from its mount effect, so a chat card's still never counts as watching.
 */
export function watchWhileVisible(watching: () => void, clock: WatchingClock = documentClock) {
  const watch = () => {
    if (!clock.hidden()) watching();
  };

  watch();

  return clock.every(watch, WATCHING_MS);
}
