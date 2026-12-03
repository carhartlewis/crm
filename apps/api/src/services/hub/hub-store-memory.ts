import type { StoredEvent } from "@comp/core/events";
import type { CreatedRun, EventRow, ListeningTrigger, NewRun } from "../workflow-store.ts";
import type {
  ClaimedDelivery,
  ClockRow,
  DeliveryKey,
  HubStore,
  OutboxRow,
  StaleListenerState,
} from "./hub-store.ts";

/**
 * In-memory hub stores with the Postgres store's rules (spec 14): the outbox's dedupe key,
 * `(event_id, listener)` fan-out, per-key order, leases and conditional updates. Each method's
 * synchronous part runs as one transaction would, so two dispatchers or two deliver jobs never
 * claim the same row.
 */

/** A transaction in memory: its writes land only when `apply` succeeds and the lease holds. */
export interface MemoryTx {
  readonly onCommit: (write: () => void) => void;
}

export interface MemoryEventRow extends OutboxRow {
  readonly occurredAt: Date;
  readonly processedAt: Date | null;
}

export interface MemoryDeliveryRow {
  readonly id: string;
  readonly eventId: string;
  readonly listener: string;
  readonly workspaceId: string;
  readonly subjectKey: string;
  readonly status: "pending" | "running" | "done" | "failed";
  readonly attempts: number;
  readonly nextAttemptAt: Date;
  readonly leasedUntil: Date | null;
  readonly errorCode: string | null;
  readonly error: string | null;
  readonly createdAt: Date;
  readonly finishedAt: Date | null;
  /** Insertion order, the tiebreak for rows made in one dispatch. */
  readonly sequence: number;
}

/** The workflow side of a claim: the memory workflow store's triggers and run rules. */
export interface MemoryRunSink {
  readonly listening: (workspaceId: string) => readonly ListeningTrigger[];
  /** Inserts the run unless a unique key clashes (ON CONFLICT DO NOTHING). */
  readonly insert: (run: NewRun) => CreatedRun | null;
}

const time = (date: Date) => date.getTime();

/** The `workflow_event` outbox in memory, shared by the memory workflow and hub stores. */
export function createMemoryOutbox(now: () => number) {
  const events = new Map<string, MemoryEventRow>();
  let sequence = 0;
  /** Insertion order of each event: rows recorded in one moment keep their order. */
  const order = new Map<string, number>();

  const insert = (rows: readonly OutboxRow[]) => {
    let inserted = 0;

    for (const row of rows) {
      if (
        row.dedupeKey !== null &&
        [...events.values()].some(
          (event) => event.workspaceId === row.workspaceId && event.dedupeKey === row.dedupeKey,
        )
      )
        continue;

      events.set(row.id, { ...row, occurredAt: new Date(now()), processedAt: null });
      order.set(row.id, (sequence += 1));
      inserted += 1;
    }

    return inserted;
  };

  const sorted = () =>
    [...events.values()].toSorted(
      (a, b) =>
        time(a.occurredAt) - time(b.occurredAt) || (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0),
    );

  return {
    insert,
    rows: sorted,
    get: (id: string) => events.get(id) ?? null,
    markProcessed: (id: string) => {
      const event = events.get(id);

      if (event) events.set(id, { ...event, processedAt: new Date(now()) });
    },
    delete: (id: string) => events.delete(id),
  };
}

export type MemoryOutbox = ReturnType<typeof createMemoryOutbox>;

const eventRowOf = (row: MemoryEventRow): EventRow => ({
  id: row.id,
  workspaceId: row.workspaceId,
  type: row.type,
  subjectId: row.subjectId,
  actorUserId: row.actorUserId,
  occurredAt: row.occurredAt,
});

const storedOf = (row: MemoryEventRow): StoredEvent => ({
  ...eventRowOf(row),
  payload: row.payload,
  depth: row.depth,
});

const sameKey = (row: MemoryDeliveryRow, key: DeliveryKey) =>
  row.listener === key.listener &&
  row.workspaceId === key.workspaceId &&
  row.subjectKey === key.subjectKey;

const isOpen = (row: MemoryDeliveryRow) => row.status === "pending" || row.status === "running";

export function createMemoryHubStore(options: {
  readonly now: () => number;
  readonly outbox?: MemoryOutbox;
  readonly runs?: MemoryRunSink;
  /** Every workspace, for reconcile. */
  readonly workspaces?: readonly string[];
}) {
  const { now } = options;
  const outbox = options.outbox ?? createMemoryOutbox(now);
  const deliveries = new Map<string, MemoryDeliveryRow>();
  const states = new Map<string, { version: number; reconciledAt: Date; dailyAt: Date | null }>();
  const clockRows: ClockRow[] = [];
  const workspaces = new Set(options.workspaces ?? []);
  const dayWorkspaces = new Set<string>();
  let sequence = 0;

  const ordered = (rows: Iterable<MemoryDeliveryRow>) =>
    [...rows].toSorted((a, b) => time(a.createdAt) - time(b.createdAt) || a.sequence - b.sequence);

  const patch = (id: string, change: Partial<MemoryDeliveryRow>) => {
    const row = deliveries.get(id);

    if (row) deliveries.set(id, { ...row, ...change });
  };

  const holds = (id: string, lease: Date) => {
    const row = deliveries.get(id);

    return (
      row?.status === "running" && row.leasedUntil !== null && time(row.leasedUntil) === time(lease)
    );
  };

  const store: HubStore<MemoryTx> = {
    insertEvents: async (rows) => outbox.insert(rows),
    insertEventIn: async (tx, row) => {
      tx.onCommit(() => void outbox.insert([row]));
    },
    causeChain: async (eventId, limit) => {
      const chain: { id: string; type: string }[] = [];
      let current = outbox.get(eventId);

      while (current && chain.length < limit) {
        chain.push({ id: current.id, type: current.type });
        current = current.causeEventId ? outbox.get(current.causeEventId) : null;
      }

      return chain;
    },

    claimEvents: async (limit, plan, route) => {
      const claimed = outbox
        .rows()
        .filter((event) => event.processedAt === null)
        .slice(0, limit);

      const runs: CreatedRun[] = [];
      const keys = new Map<string, DeliveryKey>();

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

          sequence += 1;

          const row: MemoryDeliveryRow = {
            id: `hdl_${sequence.toString().padStart(6, "0")}`,
            eventId: event.id,
            listener,
            workspaceId: event.workspaceId,
            subjectKey,
            status: "pending",
            attempts: 0,
            nextAttemptAt: new Date(now()),
            leasedUntil: null,
            errorCode: null,
            error: null,
            createdAt: new Date(now()),
            finishedAt: null,
            sequence,
          };

          deliveries.set(row.id, row);
          keys.set(`${listener}\u0000${event.workspaceId}\u0000${subjectKey}`, {
            listener,
            workspaceId: event.workspaceId,
            subjectKey,
          });
        }

        outbox.markProcessed(event.id);
      }

      return { events: claimed.map(storedOf), runs, deliveries: [...keys.values()] };
    },

    claimDeliveries: async (key, limit, at, lease) => {
      const open = ordered(
        [...deliveries.values()].filter((row) => sameKey(row, key) && isOpen(row)),
      );

      if (
        open.some(
          (row) => row.status === "running" && row.leasedUntil && time(row.leasedUntil) > time(at),
        )
      )
        return { kind: "busy" };

      const taken: ClaimedDelivery[] = [];

      for (const row of open) {
        if (taken.length >= limit) break;

        // A row in backoff blocks every later row of its key.
        if (row.status === "pending" && time(row.nextAttemptAt) > time(at)) {
          if (taken.length === 0) return { kind: "idle", nextAt: row.nextAttemptAt };

          break;
        }

        const event = outbox.get(row.eventId);

        if (!event) continue;

        patch(row.id, { status: "running", leasedUntil: lease, attempts: row.attempts + 1 });
        taken.push({ id: row.id, attempts: row.attempts + 1, event: storedOf(event) });
      }

      return taken.length > 0
        ? { kind: "claimed", lease, rows: taken }
        : { kind: "idle", nextAt: null };
    },

    completeDeliveries: async (ids, lease, apply) => {
      const writes: (() => void)[] = [];

      await apply({ onCommit: (write) => void writes.push(write) });

      if (!ids.every((id) => holds(id, lease))) return "lost";

      for (const write of writes) write();

      for (const id of ids)
        patch(id, {
          status: "done",
          leasedUntil: null,
          errorCode: null,
          error: null,
          finishedAt: new Date(now()),
        });

      return "done";
    },

    releaseDeliveries: async (lease, releases) => {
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
      }
    },

    nextAttempt: async (key) => {
      const pending = [...deliveries.values()].filter(
        (row) => sameKey(row, key) && row.status === "pending",
      );

      return pending.length === 0
        ? null
        : new Date(Math.min(...pending.map((row) => time(row.nextAttemptAt))));
    },

    expireLeases: async (at) => {
      let moved = 0;

      for (const row of deliveries.values())
        if (row.status === "running" && row.leasedUntil && time(row.leasedUntil) <= time(at)) {
          patch(row.id, { status: "pending", leasedUntil: null, nextAttemptAt: at });
          moved += 1;
        }

      return moved;
    },

    failUnknownListeners: async (known, at) => {
      let failed = 0;

      for (const row of deliveries.values())
        if (isOpen(row) && !known.includes(row.listener)) {
          patch(row.id, {
            status: "failed",
            leasedUntil: null,
            errorCode: "unknown_listener",
            error: `No listener ${row.listener}`,
            finishedAt: at,
          });
          failed += 1;
        }

      return failed;
    },

    dueKeys: async (at, limit) => {
      const keys = new Map<string, DeliveryKey>();

      for (const row of ordered(deliveries.values())) {
        if (keys.size >= limit) break;

        if (row.status === "pending" && time(row.nextAttemptAt) <= time(at))
          keys.set(`${row.listener}\u0000${row.workspaceId}\u0000${row.subjectKey}`, {
            listener: row.listener,
            workspaceId: row.workspaceId,
            subjectKey: row.subjectKey,
          });
      }

      return [...keys.values()];
    },

    prune: async (doneBefore, failedBefore, eventsBefore) => {
      let removed = 0;

      for (const row of deliveries.values()) {
        const finished = row.finishedAt ? time(row.finishedAt) : Number.POSITIVE_INFINITY;

        if (
          (row.status === "done" && finished < time(doneBefore)) ||
          (row.status === "failed" && finished < time(failedBefore))
        ) {
          deliveries.delete(row.id);
          removed += 1;
        }
      }

      let events = 0;

      for (const event of outbox.rows()) {
        if (event.processedAt === null || time(event.processedAt) >= time(eventsBefore)) continue;

        if ([...deliveries.values()].some((row) => row.eventId === event.id && isOpen(row)))
          continue;

        outbox.delete(event.id);
        events += 1;
      }

      return { deliveries: removed, events };
    },

    redrive: async (filter, at) => {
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
        moved += 1;
      }

      return moved;
    },

    staleListenerStates: async (listeners, limit) => {
      const stale: StaleListenerState[] = [];

      for (const { listener, version } of listeners)
        for (const workspaceId of [...workspaces].toSorted()) {
          if (stale.length >= limit) return stale;

          const state = states.get(`${workspaceId}:${listener}`);

          if (!state || state.version < version) stale.push({ listener, workspaceId, version });
        }

      return stale;
    },

    reconcileIn: async (state, daily, at, rebuild) => {
      const writes: (() => void)[] = [];

      await rebuild({ onCommit: (write) => void writes.push(write) });

      for (const write of writes) write();

      const key = `${state.workspaceId}:${state.listener}`;
      const before = states.get(key);

      states.set(key, {
        version: state.version,
        reconciledAt: at,
        dailyAt: daily ? at : (before?.dailyAt ?? null),
      });
    },

    workspaces: async () => [...workspaces].toSorted(),
    clockRows: async () => [...clockRows],
    dayWorkspaces: async () => [...dayWorkspaces].toSorted(),
  };

  return {
    store,
    outbox,
    /** Test setup and reads. */
    deliveries: () => ordered(deliveries.values()),
    delivery: (id: string) => deliveries.get(id) ?? null,
    events: () => outbox.rows(),
    state: (workspaceId: string, listener: string) =>
      states.get(`${workspaceId}:${listener}`) ?? null,
    addWorkspace: (workspaceId: string) => workspaces.add(workspaceId),
    addClockRow: (row: ClockRow) => clockRows.push(row),
    addDayWorkspace: (workspaceId: string) => dayWorkspaces.add(workspaceId),
  };
}
