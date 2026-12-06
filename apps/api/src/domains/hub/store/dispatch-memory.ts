/** The memory hub store's outbox and dispatch (spec 8.1, 8.2). */
import type { CreatedRun } from "../../workflows/workflow-store.ts";
import type { DeliveryKey, HubStoreOf } from "../hub-store.ts";
import {
  eventRowOf,
  keyOfRow,
  type MemoryDeliveryRow,
  type MemoryHubState,
  type MemoryTx,
  storedOf,
} from "./state-memory.ts";

type Dispatch = Pick<
  HubStoreOf<MemoryTx>,
  "insertEvents" | "insertEventIn" | "causeChain" | "claimEvents"
>;

export function memoryDispatch(state: MemoryHubState): Dispatch {
  const { outbox, deliveries, options, call, now, counter } = state;

  return {
    insertEvents: (rows) => call(() => outbox.insert(rows)),
    insertEventIn: (tx, row) =>
      call(() => {
        tx.onCommit(() => {
          outbox.insert([row]);
        });
      }),
    causeChain: (eventId, limit) =>
      call(() => {
        const chain: { id: string; type: string }[] = [];
        let current = outbox.get(eventId);

        while (current && chain.length < limit) {
          chain.push({ id: current.id, type: current.type });
          current = current.causeEventId ? outbox.get(current.causeEventId) : null;
        }

        return chain;
      }),

    claimEvents: (limit, plan, route, planCheck) =>
      call(() => {
        const claimed = outbox
          .rows()
          .filter((event) => event.processedAt === null)
          .slice(0, limit);

        const runs: CreatedRun[] = [];
        const keys = new Map<string, DeliveryKey>();
        let checkRuns = 0;

        for (const event of claimed) {
          const listening = options.runs?.listening(event.workspaceId) ?? [];

          for (const run of plan(eventRowOf(event), listening)) {
            const created = options.runs?.insert(run);

            if (created) runs.push(created);
          }

          for (const { listener, subjectKey } of route(storedOf(event))) {
            if (
              [...deliveries.values()].some(
                (row) => row.eventId === event.id && row.listener === listener,
              )
            )
              continue;

            counter.sequence += 1;

            const check = options.runs?.check(event.workspaceId, listener) ?? null;
            const planned = check ? planCheck(eventRowOf(event), check) : null;
            const created = planned ? (options.runs?.insert(planned) ?? null) : null;
            const held = check?.workflow.status === "paused";

            if (created) checkRuns += 1;

            const row: MemoryDeliveryRow = {
              id: `hdl_${counter.sequence.toString().padStart(6, "0")}`,
              eventId: event.id,
              listener,
              workspaceId: event.workspaceId,
              subjectKey,
              status: held ? "paused" : "pending",
              runId: created?.id ?? null,
              attempts: 0,
              nextAttemptAt: new Date(now()),
              leasedUntil: null,
              errorCode: null,
              error: null,
              createdAt: new Date(now()),
              finishedAt: null,
              sequence: counter.sequence,
            };

            deliveries.set(row.id, row);

            if (held) continue;

            keys.set(...keyOfRow(row));
          }

          outbox.markProcessed(event.id);
        }

        return {
          events: claimed.map(storedOf),
          runs,
          deliveries: [...keys.values()],
          checkRuns,
        };
      }),
  };
}
