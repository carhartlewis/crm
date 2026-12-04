import type { StoredEvent } from "@comp/core/events";
import { BUILTIN_STEP_KEY } from "@comp/workflows/definition";
import type { JsonValue } from "@comp/workflows/json";
import type {
  CreatedRun,
  EventRow,
  ListeningTrigger,
  NewRun,
  RunRow,
  StepRow,
} from "../workflow-store.ts";
import type {
  CheckTarget,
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
  readonly status: "pending" | "running" | "done" | "failed" | "paused";
  /** Its run of the workspace's check workflow (ADR 0057). */
  readonly runId: string | null;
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
  /** The workspace's check workflow for a listener, not archived (ADR 0057). */
  readonly check: (workspaceId: string, listener: string) => CheckTarget | null;
  readonly run: (runId: string) => RunRow | null;
  readonly patchRun: (runId: string, patch: Partial<RunRow>) => void;
  readonly steps: (runId: string) => readonly StepRow[];
  readonly patchStep: (runId: string, nodeKey: string, patch: Partial<StepRow>) => void;
  readonly deleteRun: (runId: string) => void;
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

/** Rows whose event stays: open, or held by a paused check. */
const keepsEvent = (row: MemoryDeliveryRow) => isOpen(row) || row.status === "paused";

/** Moves a delivery's run and built-in step (spec 10.2); only while the hub drives the run. */
function moveRun(
  sink: MemoryRunSink | undefined,
  runId: string | null,
  run: Partial<RunRow>,
  step: Partial<StepRow>,
) {
  if (!sink || !runId || sink.run(runId)?.driver !== "hub") return;

  sink.patchRun(runId, run);
  sink.patchStep(runId, BUILTIN_STEP_KEY, step);
}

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

  /** Whether the workspace's check for this listener is paused (ADR 0057). */
  const paused = (workspaceId: string, listener: string) =>
    options.runs?.check(workspaceId, listener)?.workflow.status === "paused";

  /**
   * A done delivery's run (spec 10.2): its built-in step succeeds with the batch's output, and
   * the run succeeds, or goes to the engine when its version has added steps (skipped while the
   * workflow is suspended). True when the engine takes it.
   */
  const finishRun = (runId: string, output: JsonValue) => {
    const sink = options.runs;
    const run = sink?.run(runId);

    if (!sink || run?.driver !== "hub") return false;

    const finishedAt = new Date(now());

    sink.patchStep(runId, BUILTIN_STEP_KEY, {
      status: "succeeded",
      output,
      error: null,
      resumeAt: null,
      finishedAt,
    });

    const added = sink.steps(runId).filter((step) => step.nodeKey !== BUILTIN_STEP_KEY);
    const delivery = [...deliveries.values()].find((row) => row.runId === runId);
    const target = delivery ? sink.check(delivery.workspaceId, delivery.listener) : null;
    const suspended = target !== null && target.workflow.suspendedReason !== null;

    if (added.length === 0 || suspended) {
      for (const step of added)
        if (step.status === "pending") sink.patchStep(runId, step.nodeKey, { status: "skipped" });

      sink.patchRun(runId, {
        status: "succeeded",
        error: null,
        finishedAt,
        skippedReason: added.length > 0 ? "suspended" : run.skippedReason,
      });

      return false;
    }

    sink.patchRun(runId, { status: "queued", driver: "engine", error: null, finishedAt: null });

    return true;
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

    claimEvents: async (limit, plan, route, planCheck) => {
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

          sequence += 1;

          const check = options.runs?.check(event.workspaceId, listener) ?? null;
          const planned = check ? planCheck(eventRowOf(event), check) : null;
          const created = planned ? (options.runs?.insert(planned) ?? null) : null;
          const held = check?.workflow.status === "paused";

          if (created) checkRuns += 1;

          const row: MemoryDeliveryRow = {
            id: `hdl_${sequence.toString().padStart(6, "0")}`,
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
            sequence,
          };

          deliveries.set(row.id, row);

          if (held) continue;

          keys.set(`${listener}\u0000${event.workspaceId}\u0000${subjectKey}`, {
            listener,
            workspaceId: event.workspaceId,
            subjectKey,
          });
        }

        outbox.markProcessed(event.id);
      }

      return {
        events: claimed.map(storedOf),
        runs,
        deliveries: [...keys.values()],
        checkRuns,
      };
    },

    claimDeliveries: async (key, limit, at, lease) => {
      if (options.runs?.check(key.workspaceId, key.listener)?.workflow.status === "paused") {
        for (const row of deliveries.values())
          if (sameKey(row, key) && row.status === "pending") patch(row.id, { status: "paused" });

        return { kind: "idle", nextAt: null };
      }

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
        ? { kind: "claimed", lease, rows: taken }
        : { kind: "idle", nextAt: null };
    },

    completeDeliveries: async (ids, lease, apply) => {
      const writes: (() => void)[] = [];

      const output = await apply({ onCommit: (write) => void writes.push(write) });

      if (!ids.every((id) => holds(id, lease))) return { kind: "lost" };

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
          moveRun(options.runs, row.runId, { status: "queued" }, { status: "pending" });
          moved += 1;
        }

      return moved;
    },

    unpauseDeliveries: async (at) => {
      let moved = 0;

      for (const row of deliveries.values())
        if (row.status === "paused" && !paused(row.workspaceId, row.listener)) {
          patch(row.id, { status: "pending", nextAttemptAt: at });
          moved += 1;
        }

      return moved;
    },

    failUnknownListeners: async (known, at) => {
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
    },

    pendingKeys: async (workspaceId, listener) => {
      const keys = new Map<string, DeliveryKey>();

      for (const row of ordered(deliveries.values()))
        if (
          row.workspaceId === workspaceId &&
          row.listener === listener &&
          row.status === "pending"
        )
          keys.set(row.subjectKey, {
            listener,
            workspaceId,
            subjectKey: row.subjectKey,
          });

      return [...keys.values()];
    },

    checkPaused: async (workspaceId, listener) => paused(workspaceId, listener),

    staleListenerStates: async (listeners, limit) => {
      const stale: StaleListenerState[] = [];

      for (const { listener, version } of listeners)
        for (const workspaceId of [...workspaces].toSorted()) {
          if (stale.length >= limit) return stale;

          const state = states.get(`${workspaceId}:${listener}`);

          if ((!state || state.version < version) && !paused(workspaceId, listener))
            stale.push({ listener, workspaceId, version });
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
    /**
     * What a check's pause or resume writes beside its status (the admin store's
     * `deliveries`, ADR 0057): pending rows held, or held rows pending and due now.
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
