import type { ClockRow, HubStoreOf } from "./hub-store.ts";
import { memoryDelivery } from "./store/delivery-memory.ts";
import { memoryDispatch } from "./store/dispatch-memory.ts";
import { memoryRepair } from "./store/repair-memory.ts";
import { type MemoryHubOptions, memoryHubState, type MemoryTx } from "./store/state-memory.ts";

export {
  createMemoryOutbox,
  type MemoryEventRow,
  type MemoryOutbox,
} from "./store/outbox-memory.ts";

export type { MemoryDeliveryRow, MemoryRunSink, MemoryTx } from "./store/state-memory.ts";

/**
 * In-memory hub stores with the Postgres store's rules (spec 14): the outbox's dedupe key,
 * `(event_id, listener)` fan-out, per-key order, leases and conditional updates. Each call reads
 * the Effect `Clock`, then runs its synchronous part as one transaction would, so two dispatchers
 * or two deliver jobs never claim the same row (ADR 0062).
 */
export function createMemoryHubStore(options: MemoryHubOptions = {}) {
  const state = memoryHubState(options);
  const { deliveries, outbox, ordered, patch, now } = state;

  const store: HubStoreOf<MemoryTx> = {
    ...memoryDispatch(state),
    ...memoryDelivery(state),
    ...memoryRepair(state),
  };

  return {
    store,
    outbox,
    /** Test setup and reads. */
    deliveries: () => ordered(deliveries.values()),
    delivery: (id: string) => deliveries.get(id) ?? null,
    events: () => outbox.rows(),
    state: (workspaceId: string, listener: string) =>
      state.states.get(`${workspaceId}:${listener}`) ?? null,
    addWorkspace: (workspaceId: string) => state.workspaces.add(workspaceId),
    addClockRow: (row: ClockRow) => state.clockRows.push(row),
    addDayWorkspace: (workspaceId: string) => state.dayWorkspaces.add(workspaceId),
    /**
     * What a check's pause or resume writes beside its status (the admin store's
     * `deliveries`, ADR 0057): pending rows held, or held rows pending and due at the store's
     * last call.
     */
    holdDeliveries: (workspaceId: string, listener: string, hold: boolean) => {
      for (const row of deliveries.values())
        if (row.workspaceId === workspaceId && row.listener === listener)
          if (hold && row.status === "pending") patch(row.id, { status: "paused" });
          else if (!hold && row.status === "paused")
            patch(row.id, { status: "pending", nextAttemptAt: new Date(now()) });
    },
  };
}

export type MemoryHubStore = ReturnType<typeof createMemoryHubStore>;
