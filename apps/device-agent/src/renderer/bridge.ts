import type { AgentSnapshot, DeviceAgentBridge } from "../shared/types.ts";

declare global {
  interface Window {
    /** The preload's bridge (`src/preload.ts`). */
    readonly deviceAgent: DeviceAgentBridge;
  }
}

/**
 * The snapshot main pushes, as an external store for `useSyncExternalStore`: read before the
 * first render, then replaced on every push.
 */
export function snapshotStore(bridge: DeviceAgentBridge, initial: AgentSnapshot) {
  let current = initial;

  return {
    subscribe: (notify: () => void) =>
      bridge.onSnapshot((snapshot) => {
        current = snapshot;
        notify();
      }),
    get: () => current,
  };
}

export type SnapshotStore = ReturnType<typeof snapshotStore>;
