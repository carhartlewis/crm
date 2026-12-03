import type { EventType } from "@comp/core/events";

/** What the loop walk reads of a listener: the events it takes and the events it can emit. */
export interface ListenerEdges {
  readonly id: string;
  readonly events: readonly EventType[];
  readonly emits: readonly EventType[];
}

/**
 * The longest chain of events through listeners' `emits` that never repeats an event type
 * (spec 8.2): its first event has depth 0, each listener's event one more. The cap of
 * `MAX_EVENT_DEPTH` must stay above its depth, so only a true loop reaches it.
 */
export function longestChain(listeners: readonly ListenerEdges[], starts: readonly EventType[]) {
  let longest: readonly EventType[] = [];

  const walk = (chain: readonly EventType[]) => {
    if (chain.length > longest.length) longest = chain;

    const last = chain.at(-1);

    for (const listener of listeners) {
      if (last === undefined || !listener.events.includes(last)) continue;

      for (const next of listener.emits) if (!chain.includes(next)) walk([...chain, next]);
    }
  };

  for (const start of starts) walk([start]);

  return { depth: Math.max(0, longest.length - 1), chain: longest };
}
