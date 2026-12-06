import type { EventType, HubEventInput, StoredEvent } from "@comp/core/events";
import type { JsonValue } from "@comp/workflows/json";
import { Context, Effect, Layer } from "effect";
import { Database } from "../../platform/database.ts";
import type { StoreError } from "../../platform/failures.ts";
import { Postgres } from "../../platform/postgres.ts";
import type { DbTx } from "../../platform/txid.ts";
import type { DeviceClockRow } from "../devices/clock.ts";
import type {
  CreatedRun,
  EventRow,
  ListeningTrigger,
  NewRun,
  TriggerRow,
  VersionRow,
  WorkflowRow,
} from "../workflows/workflow-store.ts";
import { pgHubStore } from "./hub-store-pg.ts";

/**
 * What the hub reads and writes (ADR 0054, spec 8): the `workflow_event` outbox, `hub_delivery`
 * and `hub_listener_state`. Every call is one named effect that fails with a `StoreError` (ADR
 * 0062): Postgres in the API (`hub-store-pg.ts`), `createMemoryHubStore` in tests. `Tx` is the
 * transaction a listener's `apply` runs in: a Prisma transaction in the API.
 */

/** An event to record: an API write's, the clock's, or a listener's through `ctx.emit`. */
export type HubRecordInput<T extends EventType = EventType> = HubEventInput<T> & {
  readonly workspaceId: string;
};

/** A row for the outbox, its payload already encoded by the catalog schema. */
export interface OutboxRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly type: string;
  readonly subjectId: string | null;
  readonly actorUserId: string | null;
  readonly payload: unknown;
  readonly dedupeKey: string | null;
  readonly depth: number;
  readonly causeEventId: string | null;
}

/** The deliveries of one listener, workspace and subject key: one order, one advisory lock. */
export interface DeliveryKey {
  readonly listener: string;
  readonly workspaceId: string;
  readonly subjectKey: string;
}

/** Which listeners an event goes to, and under which subject key. */
export interface DeliveryRoute {
  readonly listener: string;
  readonly subjectKey: string;
}

/**
 * A workspace's system workflow for one listener (`check:<listener>`, ADR 0057), as dispatch
 * plans a delivery's run from it: not archived, with its active version and event triggers.
 */
export interface CheckTarget {
  readonly workflow: WorkflowRow;
  readonly version: VersionRow | null;
  readonly triggers: readonly TriggerRow[];
}

/** What one dispatch page claimed and wrote in its transaction. */
export interface ClaimedPage {
  readonly events: readonly StoredEvent[];
  readonly runs: readonly CreatedRun[];
  /** The keys that got a new `pending` delivery, once each (a paused check's rows wait). */
  readonly deliveries: readonly DeliveryKey[];
  /** Runs of check workflows, one per delivery (driver `hub`). */
  readonly checkRuns: number;
}

/** A claimed delivery with its event, which stays until no delivery for it is open. */
export interface ClaimedDelivery {
  readonly id: string;
  /** Its run of the workspace's check workflow, or null when the check was not made yet. */
  readonly runId: string | null;
  readonly attempts: number;
  readonly event: StoredEvent;
}

export type DeliveryClaim =
  /** Rows now `running` under `lease`, oldest first. */
  | {
      readonly kind: "claimed";
      readonly lease: Date;
      readonly rows: readonly ClaimedDelivery[];
    }
  /** A row of the key runs with a live lease; its job queues what follows. */
  | { readonly kind: "busy" }
  /** Nothing due: `nextAt` is the first row in backoff, or null when nothing is open. */
  | { readonly kind: "idle"; readonly nextAt: Date | null };

/** How one claimed delivery ends when its job fails. */
export interface DeliveryRelease {
  readonly id: string;
  readonly status: "pending" | "failed";
  readonly attempts: number;
  readonly nextAttemptAt: Date;
  readonly errorCode: string;
  readonly error: string;
  /**
   * Its run (spec 10.2): `waiting` for a retry or the agent (the built-in step waits until
   * `nextAttemptAt`), `queued` behind an earlier failed delivery, or `failed`.
   */
  readonly run: { readonly status: "waiting" | "queued" | "failed"; readonly error: string };
}

/** How a delivery batch's transaction ended. */
export type DeliveryCompletion =
  /** Done; `handedOff` are runs now `queued` for the engine's added steps. */
  | { readonly kind: "done"; readonly handedOff: readonly string[] }
  /** A row lost its lease; nothing was written. */
  | { readonly kind: "lost" };

/** A listener whose output every workspace below `version` must rebuild (spec 8.8). */
export interface ListenerVersion {
  readonly listener: string;
  readonly version: number;
}

export interface StaleListenerState {
  readonly listener: string;
  readonly workspaceId: string;
  readonly version: number;
}

/** Which failed rows a redrive sets back to `pending` (spec 8.7). */
export interface RedriveFilter {
  readonly listener: string;
  readonly workspaceId?: string | null;
  readonly since?: Date | null;
}

/** What one prune removed (spec 8.7). */
export interface Pruned {
  readonly deliveries: number;
  readonly events: number;
  /** Succeeded hub runs that went with their done deliveries. */
  readonly runs: number;
}

/** One time column value the clock may turn into events (spec 8.9). */
export type ClockRow =
  | {
      readonly kind: "signal_fix_by";
      readonly id: string;
      readonly workspaceId: string;
      readonly at: Date;
      readonly severity: string | null;
    }
  | {
      readonly kind: "evidence_valid_until";
      readonly id: string;
      readonly workspaceId: string;
      readonly at: Date;
      readonly frequency: string;
    }
  | {
      readonly kind: "person_check_valid_until";
      readonly id: string;
      readonly workspaceId: string;
      readonly at: Date;
      readonly checkKind: string;
    }
  | {
      readonly kind: "policy_next_review";
      readonly id: string;
      readonly workspaceId: string;
      readonly at: Date;
    }
  | {
      readonly kind: "vendor_review_due";
      readonly id: string;
      readonly workspaceId: string;
      readonly at: Date;
    }
  | {
      readonly kind: "risk_acceptance_expires";
      readonly id: string;
      readonly workspaceId: string;
      readonly at: Date;
      readonly riskId: string;
    }
  | {
      readonly kind: "report_valid_until";
      readonly id: string;
      readonly workspaceId: string;
      readonly at: Date;
      readonly documentKind: string;
    }
  | DeviceClockRow;

type Call<A> = Effect.Effect<A, StoreError>;

export interface HubStoreOf<Tx> {
  // The outbox.

  /** Inserts events outside any write (`recordNow`, the clock); a known dedupe key is skipped. */
  readonly insertEvents: (rows: readonly OutboxRow[]) => Call<number>;
  /** Inserts one event in the caller's transaction; a known dedupe key is skipped. */
  readonly insertEventIn: (tx: Tx, row: OutboxRow) => Call<void>;
  /** The event and the events that caused it, newest first, for the loop guard's log. */
  readonly causeChain: (
    eventId: string,
    limit: number,
  ) => Call<readonly { id: string; type: string }[]>;

  // Dispatch (spec 8.1).

  /**
   * In one transaction: locks up to `limit` unprocessed events in `occurred_at` order (`FOR
   * UPDATE SKIP LOCKED`), inserts the runs `plan` gives (ON CONFLICT on `(event_id,
   * trigger_id)`; check workflows never listen here), one delivery per route (ON CONFLICT on
   * `(event_id, listener)`) with the run `planCheck` gives from the workspace's check workflow
   * (`paused` while that workflow is paused), and marks the events processed.
   */
  readonly claimEvents: (
    limit: number,
    plan: (event: EventRow, listening: readonly ListeningTrigger[]) => readonly NewRun[],
    route: (event: StoredEvent) => readonly DeliveryRoute[],
    planCheck: (event: EventRow, check: CheckTarget) => NewRun | null,
  ) => Call<ClaimedPage>;

  // Delivery (spec 8.1, 8.7).

  /**
   * The claim transaction: under the key's advisory lock, takes up to `limit` open rows oldest
   * first, stops at the first row in backoff, and skips the key while a row runs with a live
   * lease. The rows become `running` with `lease` and one more attempt, and so do their runs and
   * built-in steps. While the key's check is paused its pending rows become `paused` instead,
   * and the claim is idle.
   */
  readonly claimDeliveries: (
    key: DeliveryKey,
    limit: number,
    now: Date,
    lease: Date,
  ) => Call<DeliveryClaim>;
  /**
   * Runs `apply` and marks the rows `done` in one transaction, with their runs: the built-in
   * step `succeeded` with the output `apply` returns, and the run `succeeded`, or `queued` for
   * the engine (driver `engine`) when its version has added steps. While the workflow is
   * suspended the added steps are skipped (`skipped_reason = 'suspended'`). `lost` (and nothing
   * written) when a row no longer holds `lease`: its lease ended and another job took it. A
   * failure of `apply` rolls the transaction back and keeps its type.
   */
  readonly completeDeliveries: <E>(
    ids: readonly string[],
    lease: Date,
    apply: (tx: Tx) => Effect.Effect<JsonValue, E>,
  ) => Effect.Effect<DeliveryCompletion, E | StoreError>;
  /** Ends rows that failed, while they still hold `lease`, and moves their runs. */
  readonly releaseDeliveries: (lease: Date, releases: readonly DeliveryRelease[]) => Call<void>;
  /** The first `next_attempt_at` of the key's pending rows, or null when none is pending. */
  readonly nextAttempt: (key: DeliveryKey) => Call<Date | null>;

  // Repair (spec 8.5, 8.7).

  /** Rows whose lease ended go back to `pending`, due now. The number moved. */
  readonly expireLeases: (now: Date) => Call<number>;
  /**
   * Paused rows whose check is no longer paused go back to `pending`, due now (ADR 0057): a
   * backstop for a resume that raced a dispatch or a claim. The number moved.
   */
  readonly unpauseDeliveries: (now: Date) => Call<number>;
  /** Open rows of listeners the registry no longer lists become `failed` (`unknown_listener`). */
  readonly failUnknownListeners: (known: readonly string[], now: Date) => Call<number>;
  /** Keys with a pending row that is due, oldest first. */
  readonly dueKeys: (now: Date, limit: number) => Call<readonly DeliveryKey[]>;
  /**
   * Done rows finished before `doneBefore`, failed rows finished before `failedBefore`, and
   * events processed before `eventsBefore` with no pending or running delivery.
   */
  readonly prune: (doneBefore: Date, failedBefore: Date, eventsBefore: Date) => Call<Pruned>;
  /** Failed rows go back to `pending` with no attempts. The number moved. */
  readonly redrive: (filter: RedriveFilter, now: Date) => Call<number>;

  // Reconcile (spec 8.8).

  /** Keys of one workspace and listener with a pending row, for a resume (ADR 0057). */
  readonly pendingKeys: (workspaceId: string, listener: string) => Call<readonly DeliveryKey[]>;
  /** Whether the workspace's check for this listener is paused: its reconciles wait. */
  readonly checkPaused: (workspaceId: string, listener: string) => Call<boolean>;

  /** Workspaces whose state for a listener is missing or below its version; paused checks wait. */
  readonly staleListenerStates: (
    listeners: readonly ListenerVersion[],
    limit: number,
  ) => Call<readonly StaleListenerState[]>;
  /**
   * Runs `rebuild` in one transaction and sets the workspace's `hub_listener_state` to `version`
   * (and `daily_at` for a daily pass). A failure of `rebuild` rolls it back and keeps its type.
   */
  readonly reconcileIn: <E>(
    state: StaleListenerState,
    daily: boolean,
    now: Date,
    rebuild: (tx: Tx) => Effect.Effect<void, E>,
  ) => Effect.Effect<void, E | StoreError>;
  readonly workspaces: () => Call<readonly string[]>;

  // The clock (spec 8.9).

  /**
   * Time column values with a moment in `(from, to]`: the value itself, or the value less one of
   * its offsets (an evidence item's window, 14 days before a review or an acceptance's expiry).
   * Read through their partial indexes; `planClock` picks the moments.
   */
  readonly clockRows: (from: Date, to: Date) => Call<readonly ClockRow[]>;
  /** Workspaces with an active framework, for `workspace.day_closed`. */
  readonly dayWorkspaces: () => Call<readonly string[]>;
}

/** The hub store of the API: its transactions are Prisma transactions, which listeners write in. */
export type HubStoreService = HubStoreOf<DbTx>;

export class HubStore extends Context.Service<HubStore, HubStoreService>()(
  "@comp/api/hub/HubStore",
) {
  /** The Postgres adapter: raw SQL over the shared pool, Prisma for the listener transactions. */
  static readonly layer = Layer.effect(
    HubStore,
    Effect.gen(function* () {
      return pgHubStore(yield* Postgres, yield* Database);
    }),
  );
}
