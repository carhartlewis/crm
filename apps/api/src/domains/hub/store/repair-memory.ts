/** The memory hub store's repair, reconcile and clock reads (spec 8.5, 8.7, 8.8, 8.9). */
import { Effect } from "effect";
import type { DeliveryKey, HubStoreOf, StaleListenerState } from "../hub-store.ts";
import {
  keepsEvent,
  keyOfRow,
  type MemoryHubState,
  type MemoryTx,
  moveRun,
  time,
} from "./state-memory.ts";

type Repair = Omit<
  HubStoreOf<MemoryTx>,
  | "insertEvents"
  | "insertEventIn"
  | "causeChain"
  | "claimEvents"
  | "claimDeliveries"
  | "completeDeliveries"
  | "releaseDeliveries"
  | "nextAttempt"
>;

export function memoryRepair(state: MemoryHubState): Repair {
  const { outbox, deliveries, options, call, ordered, patch, paused, states } = state;

  return {
    expireLeases: (at) =>
      call(() => {
        let moved = 0;

        for (const row of deliveries.values())
          if (row.status === "running" && row.leasedUntil && time(row.leasedUntil) <= time(at)) {
            patch(row.id, { status: "pending", leasedUntil: null, nextAttemptAt: at });
            moveRun(options.runs, row.runId, { status: "queued" }, { status: "pending" });
            moved += 1;
          }

        return moved;
      }),

    unpauseDeliveries: (at) =>
      call(() => {
        let moved = 0;

        for (const row of deliveries.values())
          if (row.status === "paused" && !paused(row.workspaceId, row.listener)) {
            patch(row.id, { status: "pending", nextAttemptAt: at });
            moved += 1;
          }

        return moved;
      }),

    failUnknownListeners: (known, at) =>
      call(() => {
        let failed = 0;

        for (const row of deliveries.values())
          if (keepsEvent(row) && !known.includes(row.listener)) {
            patch(row.id, {
              status: "failed",
              leasedUntil: null,
              errorCode: "unknown_listener",
              error: `No listener ${row.listener}`,
              finishedAt: at,
            });
            moveRun(
              options.runs,
              row.runId,
              { status: "failed", error: `No listener ${row.listener}`, finishedAt: at },
              {},
            );
            failed += 1;
          }

        return failed;
      }),

    dueKeys: (at, limit) =>
      call(() => {
        const keys = new Map<string, DeliveryKey>();

        for (const row of ordered(deliveries.values())) {
          if (keys.size >= limit) break;

          if (row.status === "pending" && time(row.nextAttemptAt) <= time(at))
            keys.set(...keyOfRow(row));
        }

        return [...keys.values()];
      }),

    prune: (doneBefore, failedBefore, eventsBefore) =>
      call(() => {
        let removed = 0;
        let prunedRuns = 0;

        for (const row of deliveries.values()) {
          const finished = row.finishedAt ? time(row.finishedAt) : Number.POSITIVE_INFINITY;

          if (
            (row.status === "done" && finished < time(doneBefore)) ||
            (row.status === "failed" && finished < time(failedBefore))
          ) {
            deliveries.delete(row.id);
            removed += 1;

            const run = row.runId ? options.runs?.run(row.runId) : null;

            // Done rows go with their succeeded hub runs (ADR 0057).
            if (row.status === "done" && run?.driver === "hub" && run.status === "succeeded") {
              options.runs?.deleteRun(run.id);
              prunedRuns += 1;
            }
          }
        }

        let events = 0;

        for (const event of outbox.rows()) {
          if (event.processedAt === null || time(event.processedAt) >= time(eventsBefore)) continue;

          if ([...deliveries.values()].some((row) => row.eventId === event.id && keepsEvent(row)))
            continue;

          outbox.delete(event.id);
          events += 1;
        }

        return { deliveries: removed, events, runs: prunedRuns };
      }),

    redrive: (filter, at) =>
      call(() => {
        let moved = 0;

        for (const row of deliveries.values()) {
          if (
            row.status !== "failed" ||
            row.listener !== filter.listener ||
            (filter.workspaceId && row.workspaceId !== filter.workspaceId) ||
            (filter.since && (!row.finishedAt || time(row.finishedAt) < time(filter.since)))
          )
            continue;

          patch(row.id, { status: "pending", attempts: 0, nextAttemptAt: at, finishedAt: null });

          if (options.runs?.run(row.runId ?? "")?.status === "failed")
            moveRun(
              options.runs,
              row.runId,
              { status: "queued", error: null, finishedAt: null },
              { status: "pending", error: null, finishedAt: null },
            );

          moved += 1;
        }

        return moved;
      }),

    pendingKeys: (workspaceId, listener) =>
      call(() => {
        const keys = new Map<string, DeliveryKey>();

        for (const row of ordered(deliveries.values()))
          if (
            row.workspaceId === workspaceId &&
            row.listener === listener &&
            row.status === "pending"
          )
            keys.set(row.subjectKey, { listener, workspaceId, subjectKey: row.subjectKey });

        return [...keys.values()];
      }),

    checkPaused: (workspaceId, listener) => call(() => paused(workspaceId, listener)),

    staleListenerStates: (listeners, limit) =>
      call(() => {
        const stale: StaleListenerState[] = [];

        for (const { listener, version } of listeners)
          for (const workspaceId of [...state.workspaces].toSorted()) {
            if (stale.length >= limit) return stale;

            const current = states.get(`${workspaceId}:${listener}`);

            if ((!current || current.version < version) && !paused(workspaceId, listener))
              stale.push({ listener, workspaceId, version });
          }

        return stale;
      }),

    reconcileIn: (listenerState, daily, at, rebuild) => {
      const writes: (() => void)[] = [];

      return rebuild({ onCommit: (write) => writes.push(write) }).pipe(
        Effect.andThen(
          call(() => {
            for (const write of writes) write();

            const key = `${listenerState.workspaceId}:${listenerState.listener}`;
            const before = states.get(key);

            states.set(key, {
              version: listenerState.version,
              reconciledAt: at,
              dailyAt: daily ? at : (before?.dailyAt ?? null),
            });
          }),
        ),
      );
    },

    workspaces: () => call(() => [...state.workspaces].toSorted()),
    clockRows: () => call(() => [...state.clockRows]),
    dayWorkspaces: () => call(() => [...state.dayWorkspaces].toSorted()),
  };
}
