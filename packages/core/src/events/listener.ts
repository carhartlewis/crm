import { type Effect, Schema } from "effect";
import type { EventType, HubEvent, HubEventInput } from "./index.ts";

/**
 * The hub listener contract (ADR 0054, spec 8.3). A listener is code in a static registry
 * (`apps/api/src/services/hub/listeners`) that the hub runs for given events, as a direct BullMQ
 * job. The transaction and writer types belong to the API, so they are parameters here.
 */

/** Kebab case, such as `control-state`. Stored on every delivery, so it never changes. */
export type ListenerId = string;

export const LISTENER_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

export const LISTENER_ERROR_CODES = [
  "agent_off",
  "upstream",
  "conflict",
  "invalid",
  "bug",
] as const;

export type ListenerErrorCode = (typeof LISTENER_ERROR_CODES)[number];

/**
 * A listener's typed failure. The deliveries go back to `pending` with backoff, or `failed` after
 * 8 attempts; `agent_off` waits without counting an attempt (spec 8.7).
 */
export class ListenerError extends Schema.TaggedError<ListenerError>()("ListenerError", {
  code: Schema.Literals(LISTENER_ERROR_CODES),
  message: Schema.String,
}) {}

/**
 * What a check's built-in step counts, per kind of row it changed (ADR 0057). `@comp/workflows/checks`
 * re-exports them with the run summary.
 */
export const TALLY_KEYS = [
  "people",
  "links",
  "signals",
  "proofs_added",
  "proofs_revoked",
  "control_states",
  "tasks_opened",
  "tasks_closed",
  "risks",
  "claims",
  "scores",
  "documents",
  "drifts",
  "sessions",
] as const;

export type TallyKey = (typeof TALLY_KEYS)[number];

/** What `prepare` gets: no transaction, since it may call Jev, the agent or storage. */
export interface PrepareCtx {
  readonly workspaceId: string;
  readonly now: Date;
}

/** What `apply` and `reconcile` get, inside the transaction that also marks the deliveries done. */
export interface ApplyCtx<Tx, Writers> {
  readonly tx: Tx;
  readonly workspaceId: string;
  readonly now: Date;
  /**
   * Records an event in this transaction with depth + 1. Drops and logs it past depth 10 (spec
   * 8.2). Throws a `bug` ListenerError for a type that is not in the listener's `emits`.
   */
  readonly emit: (event: HubEventInput) => Promise<void>;
  /** signals, evidence, controlState, tasks, risks, trust and score. */
  readonly writers: Writers;
  /**
   * Counts rows the delivery changed, for its run's summary (ADR 0057). The writers count
   * their own rows; a listener counts the rows it writes itself.
   */
  readonly tally: (key: TallyKey, n?: number) => void;
}

export interface HubListener<Tx, Writers, P = void> {
  /** Kebab case. Stored on every delivery, so it never changes. */
  readonly id: ListenerId;
  /** Raise it when the listener's output rules change: every workspace reconciles (spec 8.8). */
  readonly version: number;
  readonly events: readonly EventType[];
  /** Every event type that `apply` or its writers can emit. The loop test reads it (spec 8.2). */
  readonly emits: readonly EventType[];
  /** The order and coalesce key. Default: the event's subject id. */
  readonly subject?: (event: HubEvent) => string;
  /** Deliveries per job, default 50. */
  readonly batch?: number;
  /** Outside a transaction: Jev, the agent, storage. Its result must be safe to compute twice. */
  readonly prepare?: (
    events: readonly HubEvent[],
    ctx: PrepareCtx,
  ) => Effect.Effect<P, ListenerError>;
  /**
   * Inside the transaction that also marks the deliveries done. A method, so the registry can
   * hold listeners of every `P` side by side; the hub passes `prepare`'s result straight on.
   */
  apply(
    events: readonly HubEvent[],
    prepared: P,
    ctx: ApplyCtx<Tx, Writers>,
  ): Effect.Effect<void, ListenerError>;
  /** Rebuilds this listener's output for one workspace from current rows. */
  readonly reconcile?: (
    workspaceId: string,
    ctx: ApplyCtx<Tx, Writers>,
  ) => Effect.Effect<void, ListenerError>;
  /** Reconciles every workspace once a day at 03:00 UTC. */
  readonly daily?: boolean;
}

/** The default subject key: the event's subject id. */
export function subjectKeyOf<Tx, Writers, P>(
  listener: HubListener<Tx, Writers, P>,
  event: HubEvent,
) {
  return listener.subject ? listener.subject(event) : event.subjectId;
}

/** Whether a listener declares that it emits `type`; `ctx.emit` refuses any other type. */
export function canEmit<Tx, Writers, P>(listener: HubListener<Tx, Writers, P>, type: EventType) {
  return listener.emits.includes(type);
}
