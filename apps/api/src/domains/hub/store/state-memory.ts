/**
 * The state of the in-memory hub store and the rules its parts share (spec 14). Each call reads
 * the Effect `Clock` once, then runs its synchronous part as one transaction would.
 */
import type { StoredEvent } from "@comp/core/events";
import { BUILTIN_STEP_KEY } from "@comp/workflows/definition";
import type { JsonValue } from "@comp/workflows/json";
import { Clock, Effect } from "effect";
import type {
  CreatedRun,
  EventRow,
  ListeningTrigger,
  NewRun,
  RunRow,
  StepRow,
} from "../../workflows/workflow-store.ts";
import type { CheckTarget, ClockRow, DeliveryKey } from "../hub-store.ts";
import { createMemoryOutbox, type MemoryEventRow, type MemoryOutbox } from "./outbox-memory.ts";

/** A transaction in memory: its writes land only when `apply` succeeds and the lease holds. */
export interface MemoryTx {
  readonly onCommit: (write: () => void) => void;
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

export interface MemoryHubOptions {
  readonly outbox?: MemoryOutbox;
  readonly runs?: MemoryRunSink;
  /** Every workspace, for reconcile. */
  readonly workspaces?: readonly string[];
  /** The time of the store's test helpers until its first call reads the `Clock`. */
  readonly start?: number;
}

export const time = (date: Date) => date.getTime();

export const eventRowOf = (row: MemoryEventRow): EventRow => ({
  id: row.id,
  workspaceId: row.workspaceId,
  type: row.type,
  subjectId: row.subjectId,
  actorUserId: row.actorUserId,
  occurredAt: row.occurredAt,
});

export const storedOf = (row: MemoryEventRow): StoredEvent => ({
  ...eventRowOf(row),
  payload: row.payload,
  depth: row.depth,
});

export const sameKey = (row: MemoryDeliveryRow, key: DeliveryKey) =>
  row.listener === key.listener &&
  row.workspaceId === key.workspaceId &&
  row.subjectKey === key.subjectKey;

export const isOpen = (row: MemoryDeliveryRow) =>
  row.status === "pending" || row.status === "running";

/** Rows whose event stays: open, or held by a paused check. */
export const keepsEvent = (row: MemoryDeliveryRow) => isOpen(row) || row.status === "paused";

/** The key of a delivery row, and a text form to deduplicate keys by. */
export const keyOfRow = (row: MemoryDeliveryRow): [string, DeliveryKey] => [
  `${row.listener}\u0000${row.workspaceId}\u0000${row.subjectKey}`,
  { listener: row.listener, workspaceId: row.workspaceId, subjectKey: row.subjectKey },
];

/** Moves a delivery's run and built-in step (spec 10.2); only while the hub drives the run. */
export function moveRun(
  sink: MemoryRunSink | undefined,
  runId: string | null,
  run: Partial<RunRow>,
  step: Partial<StepRow>,
) {
  if (!sink || !runId || sink.run(runId)?.driver !== "hub") return;

  sink.patchRun(runId, run);
  sink.patchStep(runId, BUILTIN_STEP_KEY, step);
}

/** The store's rows and the helpers its calls share. */
export function memoryHubState(options: MemoryHubOptions) {
  const clock = { now: options.start ?? 0 };
  const now = () => clock.now;
  const outbox = options.outbox ?? createMemoryOutbox(now);
  const deliveries = new Map<string, MemoryDeliveryRow>();
  const states = new Map<string, { version: number; reconciledAt: Date; dailyAt: Date | null }>();
  const counter = { sequence: 0 };
  const clockRows: ClockRow[] = [];

  /** One call: reads the `Clock`, then runs `body` with no step in between. */
  const call = <A>(body: () => A) =>
    Effect.flatMap(Clock.currentTimeMillis, (millis) =>
      Effect.sync(() => {
        clock.now = millis;

        return body();
      }),
    );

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

  return {
    options,
    now,
    call,
    outbox,
    deliveries,
    states,
    counter,
    clockRows,
    workspaces: new Set(options.workspaces ?? []),
    dayWorkspaces: new Set<string>(),
    ordered,
    patch,
    paused,
    finishRun,
    holds,
  };
}

export type MemoryHubState = ReturnType<typeof memoryHubState>;
