/**
 * The hub's numbers and pure rules (ADR 0054, spec 8.1, 8.7, 10.2): batch sizes, leases, backoff,
 * how a failed delivery ends, and a batch's summary. No Effect services.
 */
import { type HubEvent, MAX_EVENT_DEPTH } from "@comp/core/events";
import { ListenerError, type ListenerErrorCode, type TallyKey } from "@comp/core/events/listener";
import type { JsonObject } from "@comp/workflows/json";
import { Cause } from "effect";
import type { ClaimedDelivery, DeliveryKey, DeliveryRelease } from "../hub-store.ts";

/** Events one dispatch page claims. */
export const EVENT_BATCH = 100;

/** Pages one dispatch job claims, so a backlog cannot hold the worker. */
export const MAX_EVENT_PAGES = 20;

/** A new delivery's job waits this long, so a burst of events for one subject runs as one batch. */
export const DELIVER_DELAY_MS = 1000;

/** Deliveries one `deliver` job takes, unless the listener sets `batch`. */
export const DELIVERY_BATCH = 50;

/** A running delivery holds its rows this long; `repair` returns them after (spec 8.7). */
export const LEASE_MS = 5 * 60_000;

/** A delivery fails for good after this many attempts. */
export const MAX_ATTEMPTS = 8;

const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 60 * 60_000;

/** `agent_off` waits this long, without counting an attempt, until the agent is on. */
export const AGENT_OFF_DELAY_MS = 10 * 60_000;

/** Keys one `repair` queues a `deliver` job for. */
export const DUE_KEYS_PER_REPAIR = 500;

/** `reconcile` jobs one `repair` queues for listeners whose version rose (spec 8.5). */
export const RECONCILES_PER_REPAIR = 50;

const DAY_MS = 86_400_000;

/** Done rows, and processed events with no open delivery, go after this long. */
export const DONE_RETENTION_MS = 7 * DAY_MS;

/** Failed rows stay this long for a redrive. */
export const FAILED_RETENTION_MS = 30 * DAY_MS;

/** The causes the loop guard logs at most. */
export const CHAIN_LIMIT = MAX_EVENT_DEPTH + 2;

/** A failure's message as the row keeps it (`hub_delivery.error`). */
const ERROR_LENGTH = 300;

/** What a run waiting for the agent says. */
export const AGENT_WAIT_TEXT = "Waits for the agent";

/** What a run behind a failed delivery of its key says. */
export const BEHIND_TEXT = "Waits for an earlier delivery";

/** The wait before a failed delivery's next attempt: 30 s, doubling, at most 1 h. */
export function backoffMs(attempts: number) {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_MAX_MS);
}

/** A failure as a delivery row keeps it. */
export interface Failure {
  readonly code: ListenerErrorCode;
  readonly message: string;
}

/** What one `deliver` job did. */
export type DeliverOutcome = "done" | "failed" | "busy" | "idle" | "lost" | "unknown";

/**
 * A `ListenerError` anywhere in the error's causes, else a defect: `bug`, with the first message
 * along the way (a `StoreError` has none of its own).
 */
export function failureOf(error: Error | string): Failure {
  let current: unknown = error;
  let message = error instanceof Error ? "" : error;

  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    if (current instanceof ListenerError)
      return { code: current.code, message: current.message.slice(0, ERROR_LENGTH) };

    message ||= current.message;
    current = current.cause;
  }

  return { code: "bug", message: (message || String(error)).slice(0, ERROR_LENGTH) };
}

/** A failed effect's cause as a delivery row keeps it. */
export function failureOfCause(cause: Cause.Cause<unknown>) {
  const error = Cause.squash(cause);

  return failureOf(error instanceof Error ? error : String(error));
}

/** The event a listener's emits descend from: the deepest of its batch. */
export function causeOf(events: readonly HubEvent[]): HubEvent | null {
  let deepest: HubEvent | null = null;

  for (const event of events) if (!deepest || event.depth >= deepest.depth) deepest = event;

  return deepest;
}

/** A failure as its run shows it: the code and the message. */
export const runErrorOf = (failure: Failure) =>
  `${failure.code}: ${failure.message}`.slice(0, ERROR_LENGTH);

/** How one claimed row ends after a failure, with its run (spec 10.2). */
export function releaseOf(row: ClaimedDelivery, failure: Failure, at: number): DeliveryRelease {
  const base = { id: row.id, errorCode: failure.code, error: failure.message };

  if (failure.code === "agent_off")
    return {
      ...base,
      status: "pending",
      attempts: Math.max(0, row.attempts - 1),
      nextAttemptAt: new Date(at + AGENT_OFF_DELAY_MS),
      run: { status: "waiting", error: AGENT_WAIT_TEXT },
    };

  if (row.attempts >= MAX_ATTEMPTS)
    return {
      ...base,
      status: "failed",
      attempts: row.attempts,
      nextAttemptAt: new Date(at),
      run: { status: "failed", error: runErrorOf(failure) },
    };

  return {
    ...base,
    status: "pending",
    attempts: row.attempts,
    nextAttemptAt: new Date(at + backoffMs(row.attempts)),
    run: { status: "waiting", error: runErrorOf(failure) },
  };
}

/** Rows that wait behind a failed one: pending again, with no attempt counted. */
export const waitingOf = (row: ClaimedDelivery, failure: Failure, at: number): DeliveryRelease => ({
  id: row.id,
  status: "pending",
  attempts: Math.max(0, row.attempts - 1),
  nextAttemptAt: new Date(at),
  errorCode: failure.code,
  error: `${BEHIND_TEXT}: ${failure.message}`.slice(0, ERROR_LENGTH),
  run: { status: "queued", error: BEHIND_TEXT },
});

/** A row whose event does not decode: failed for good with `invalid`. */
export const invalidOf = (row: ClaimedDelivery, message: string, at: Date): DeliveryRelease => ({
  id: row.id,
  status: "failed",
  attempts: row.attempts,
  nextAttemptAt: at,
  errorCode: "invalid",
  error: message.slice(0, ERROR_LENGTH),
  run: { status: "failed", error: runErrorOf({ code: "invalid", message }) },
});

/**
 * A batch's tally as the built-in step's output: `{ summary }`, which the added steps read as
 * `inputs.summary` (a `CheckSummary` of `@comp/workflows/checks`).
 */
export function summaryOf(
  batch: number,
  counts: ReadonlyMap<TallyKey, number>,
  emitted: number,
): JsonObject {
  const written: JsonObject = Object.fromEntries([...counts].filter(([, n]) => n > 0));

  return { summary: { batch, written, emitted } };
}

export const keyText = (key: DeliveryKey) =>
  `${key.listener} in ${key.workspaceId} (${key.subjectKey})`;
