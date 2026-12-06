/** The memory hub store's delivery calls (spec 8.1, 8.7, 10.2): claims, done marks, releases. */
import { Effect } from "effect";
import type { ClaimedDelivery, DeliveryCompletion, HubStoreOf } from "../hub-store.ts";
import {
  isOpen,
  type MemoryHubState,
  type MemoryTx,
  moveRun,
  sameKey,
  storedOf,
  time,
} from "./state-memory.ts";

type Delivery = Pick<
  HubStoreOf<MemoryTx>,
  "claimDeliveries" | "completeDeliveries" | "releaseDeliveries" | "nextAttempt"
>;

const lost: DeliveryCompletion = { kind: "lost" };

export function memoryDelivery(state: MemoryHubState): Delivery {
  const { outbox, deliveries, options, call, now, ordered, patch, holds, finishRun } = state;

  return {
    claimDeliveries: (key, limit, at, lease) =>
      call(() => {
        if (options.runs?.check(key.workspaceId, key.listener)?.workflow.status === "paused") {
          for (const row of deliveries.values())
            if (sameKey(row, key) && row.status === "pending") patch(row.id, { status: "paused" });

          return { kind: "idle", nextAt: null } as const;
        }

        const open = ordered(
          [...deliveries.values()].filter((row) => sameKey(row, key) && isOpen(row)),
        );

        if (
          open.some(
            (row) =>
              row.status === "running" && row.leasedUntil && time(row.leasedUntil) > time(at),
          )
        )
          return { kind: "busy" } as const;

        const taken: ClaimedDelivery[] = [];

        for (const row of open) {
          if (taken.length >= limit) break;

          // A row in backoff blocks every later row of its key.
          if (row.status === "pending" && time(row.nextAttemptAt) > time(at)) {
            if (taken.length === 0) return { kind: "idle", nextAt: row.nextAttemptAt } as const;

            break;
          }

          const event = outbox.get(row.eventId);

          if (!event) continue;

          patch(row.id, { status: "running", leasedUntil: lease, attempts: row.attempts + 1 });
          moveRun(
            options.runs,
            row.runId,
            {
              status: "running",
              startedAt: options.runs?.run(row.runId ?? "")?.startedAt ?? at,
              error: null,
            },
            { status: "running", attempt: row.attempts + 1, resumeAt: null, error: null },
          );
          taken.push({
            id: row.id,
            runId: row.runId,
            attempts: row.attempts + 1,
            event: storedOf(event),
          });
        }

        return taken.length > 0
          ? ({ kind: "claimed", lease, rows: taken } as const)
          : ({ kind: "idle", nextAt: null } as const);
      }),

    completeDeliveries: (ids, lease, apply) => {
      const writes: (() => void)[] = [];

      return apply({ onCommit: (write) => writes.push(write) }).pipe(
        Effect.flatMap((output) =>
          call((): DeliveryCompletion => {
            if (!ids.every((id) => holds(id, lease))) return lost;

            for (const write of writes) write();

            const handedOff: string[] = [];

            for (const id of ids) {
              patch(id, {
                status: "done",
                leasedUntil: null,
                errorCode: null,
                error: null,
                finishedAt: new Date(now()),
              });

              const runId = deliveries.get(id)?.runId ?? null;

              if (runId && finishRun(runId, output)) handedOff.push(runId);
            }

            return { kind: "done", handedOff };
          }),
        ),
      );
    },

    releaseDeliveries: (lease, releases) =>
      call(() => {
        for (const release of releases) {
          if (!holds(release.id, lease)) continue;

          patch(release.id, {
            status: release.status,
            attempts: release.attempts,
            nextAttemptAt: release.nextAttemptAt,
            leasedUntil: null,
            errorCode: release.errorCode,
            error: release.error,
            finishedAt: release.status === "failed" ? new Date(now()) : null,
          });

          const failed = release.run.status === "failed";

          moveRun(
            options.runs,
            deliveries.get(release.id)?.runId ?? null,
            {
              status: release.run.status,
              error: release.run.error,
              finishedAt: failed ? new Date(now()) : null,
            },
            {
              status: release.run.status === "waiting" ? "waiting" : failed ? "failed" : "pending",
              resumeAt: release.run.status === "waiting" ? release.nextAttemptAt : null,
              error: failed ? release.run.error : null,
              finishedAt: failed ? new Date(now()) : null,
            },
          );
        }
      }),

    nextAttempt: (key) =>
      call(() => {
        const pending = [...deliveries.values()].filter(
          (row) => sameKey(row, key) && row.status === "pending",
        );

        return pending.length === 0
          ? null
          : new Date(Math.min(...pending.map((row) => time(row.nextAttemptAt))));
      }),
  };
}
