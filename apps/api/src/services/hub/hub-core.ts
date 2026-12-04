import {
  decodeEvent,
  type HubEvent,
  type HubEventInput,
  MAX_EVENT_DEPTH,
  type StoredEvent,
} from "@comp/core/events";
import {
  type ApplyCtx,
  canEmit,
  type HubListener,
  ListenerError,
  type ListenerErrorCode,
  subjectKeyOf,
  type TallyKey,
} from "@comp/core/events/listener";
import type { JsonObject } from "@comp/workflows/json";
import { Effect, Result } from "effect";
import { type PlanId, planCheckRun, planEvent } from "../workflow-plan.ts";
import { CLOCK_WINDOW_MS, planClock } from "./clock.ts";
import type {
  ClaimedDelivery,
  DeliveryKey,
  DeliveryRelease,
  DeliveryRoute,
  HubRecordInput,
  HubStore,
  StaleListenerState,
} from "./hub-store.ts";
import { outboxRow } from "./outbox.ts";

/**
 * The hub (ADR 0054, spec 8): dispatch, delivery to listeners, repair, reconcile and the clock,
 * over an injected store, job queue and listener registry. BullMQ calls into it
 * (`hub-bullmq.ts`); tests call it directly with the memory store. Retry state lives in Postgres:
 * jobs are wake-ups only, and every job may run twice.
 */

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
const DUE_KEYS_PER_REPAIR = 500;

/** `reconcile` jobs one `repair` queues for listeners whose version rose (spec 8.5). */
export const RECONCILES_PER_REPAIR = 50;

const DAY_MS = 86_400_000;

/** Done rows, and processed events with no open delivery, go after this long. */
export const DONE_RETENTION_MS = 7 * DAY_MS;

/** Failed rows stay this long for a redrive. */
export const FAILED_RETENTION_MS = 30 * DAY_MS;

/** The causes the loop guard logs at most. */
const CHAIN_LIMIT = MAX_EVENT_DEPTH + 2;

/** A failure's message as the row keeps it (`hub_delivery.error`). */
const ERROR_LENGTH = 300;

/** The wait before a failed delivery's next attempt: 30 s, doubling, at most 1 h. */
export function backoffMs(attempts: number) {
  return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1), BACKOFF_MAX_MS);
}

/** How the hub queues its own work: BullMQ in the API, lists in tests. */
export interface HubJobs {
  /** A `deliver` job for one key, deduplicated per key, after `delayMs`. */
  deliver(key: DeliveryKey, delayMs: number): Promise<void>;
  /** A `reconcile` job; `tag` is the version or the day, so each runs once. */
  reconcile(state: StaleListenerState, daily: boolean, tag: string): Promise<void>;
  /** The deduplicated `dispatch` job. */
  wake(): Promise<void>;
}

/** Counts the rows a delivery changed, for its run's summary (ADR 0057). */
export type HubTally = (key: TallyKey, n?: number) => void;

/** The engine's `run` jobs; null while the engine is off, and runs wait `queued` for it. */
export interface RunJobs {
  run(runId: string): Promise<void>;
}

export interface HubDependencies<Tx, Writers> {
  readonly store: HubStore<Tx>;
  readonly listeners: readonly HubListener<Tx, Writers, unknown>[];
  /** The writers of one transaction; they count the rows they change through `tally`. */
  readonly writers: (tx: Tx, tally: HubTally) => Writers;
  readonly jobs: HubJobs;
  readonly runs: RunJobs | null;
  /** Ids of events, runs and step rows (`createId(ID_PREFIXES.<kind>)` in the API). */
  readonly newId: (kind: "workflow_event" | Parameters<PlanId>[0]) => string;
  readonly now: () => number;
  /** Warnings: failures, dropped events and lost leases. */
  readonly log: (message: string, cause?: unknown) => void;
}

/** A failure as a delivery row keeps it. */
interface Failure {
  readonly code: ListenerErrorCode;
  readonly message: string;
}

/** What one `deliver` job did. */
export type DeliverOutcome = "done" | "failed" | "busy" | "idle" | "lost" | "unknown";

/** A claimed row with its decoded event. */
interface Delivery {
  readonly row: ClaimedDelivery;
  readonly event: HubEvent;
}

/** Runs a listener's effect; a typed failure or a defect rejects. */
async function settle<A>(effect: Effect.Effect<A, ListenerError>): Promise<A> {
  const result = await Effect.runPromise(Effect.result(effect));

  if (Result.isFailure(result)) throw result.failure;

  return result.success;
}

/** A `ListenerError` anywhere in the rejection, else a defect: `bug`. */
function failureOf(cause: Error | string): Failure {
  let current: unknown = cause;

  for (let depth = 0; depth < 4 && current instanceof Error; depth += 1) {
    if (current instanceof ListenerError)
      return { code: current.code, message: current.message.slice(0, ERROR_LENGTH) };

    current = current.cause;
  }

  const message = cause instanceof Error ? cause.message : cause;

  return { code: "bug", message: message.slice(0, ERROR_LENGTH) };
}

/** What a rejection carries, as `failureOf` reads it. */
const caught = (cause: unknown): Error | string => (cause instanceof Error ? cause : String(cause));

/** The event a listener's emits descend from: the deepest of its batch. */
function causeOf(events: readonly HubEvent[]): HubEvent | null {
  let deepest: HubEvent | null = null;

  for (const event of events) if (!deepest || event.depth >= deepest.depth) deepest = event;

  return deepest;
}

/** A failure as its run shows it: the code and the message. */
const runErrorOf = (failure: Failure) =>
  `${failure.code}: ${failure.message}`.slice(0, ERROR_LENGTH);

/** What a run waiting for the agent says. */
export const AGENT_WAIT_TEXT = "Waits for the agent";

/** What a run behind a failed delivery of its key says. */
export const BEHIND_TEXT = "Waits for an earlier delivery";

/** How one claimed row ends after a failure, with its run (spec 10.2). */
function releaseOf(row: ClaimedDelivery, failure: Failure, at: number): DeliveryRelease {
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
const waitingOf = (row: ClaimedDelivery, failure: Failure, at: number): DeliveryRelease => ({
  id: row.id,
  status: "pending",
  attempts: Math.max(0, row.attempts - 1),
  nextAttemptAt: new Date(at),
  errorCode: failure.code,
  error: `${BEHIND_TEXT}: ${failure.message}`.slice(0, ERROR_LENGTH),
  run: { status: "queued", error: BEHIND_TEXT },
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

const keyText = (key: DeliveryKey) => `${key.listener} in ${key.workspaceId} (${key.subjectKey})`;

export function makeHub<Tx, Writers>(deps: HubDependencies<Tx, Writers>) {
  const { store, jobs, now } = deps;
  const byId = new Map(deps.listeners.map((listener) => [listener.id, listener]));

  const queued = async (what: string, adds: readonly Promise<void>[]) => {
    for (const result of await Promise.allSettled(adds))
      if (result.status === "rejected") deps.log(`hub: ${what} could not be queued`, result.reason);
  };

  const wake = async () => {
    await jobs.wake().catch((cause: unknown) => {
      deps.log("hub: wake failed; the minute dispatch picks it up", cause);
    });
  };

  // ---------------------------------------------------------------------------------------------
  // Recording (spec 8.1, 8.2).

  /** An API write's event, in its own transaction, at depth 0. Wake dispatch after the commit. */
  const recordIn = (tx: Tx, input: HubRecordInput) =>
    store.insertEventIn(tx, outboxRow(input, deps.newId("workflow_event")));

  /** Events outside any write of ours (`member.joined`, the mailbox tick), then a wake. */
  async function recordNow(inputs: readonly HubRecordInput[]) {
    if (inputs.length === 0) return 0;

    const inserted = await store.insertEvents(
      inputs.map((input) => outboxRow(input, deps.newId("workflow_event"))),
    );

    await wake();

    return inserted;
  }

  /**
   * `ctx.emit` for one listener: depth + 1 from `cause` (0 without one), dropped and logged past
   * `MAX_EVENT_DEPTH`, refused as a `bug` for a type the listener does not declare.
   */
  function emitter(
    listener: HubListener<Tx, Writers, unknown>,
    tx: Tx,
    workspaceId: string,
    cause: HubEvent | null,
    onEmit: () => void,
  ) {
    return async (input: HubEventInput) => {
      if (!canEmit(listener, input.type))
        throw new ListenerError({
          code: "bug",
          message: `${listener.id} emitted ${input.type}, which its emits do not list`,
        });

      const depth = cause ? cause.depth + 1 : 0;

      if (depth > MAX_EVENT_DEPTH) {
        const chain = cause ? await store.causeChain(cause.id, CHAIN_LIMIT) : [];

        deps.log(
          `hub: ${listener.id} dropped ${input.type} at depth ${depth} in ${workspaceId}; chain ${chain
            .map((link) => `${link.type} ${link.id}`)
            .join(" ← ")}`,
        );

        return;
      }

      await store.insertEventIn(
        tx,
        outboxRow(
          { ...input, workspaceId },
          deps.newId("workflow_event"),
          depth,
          cause?.id ?? null,
        ),
      );
      onEmit();
    };
  }

  function applyCtx(
    listener: HubListener<Tx, Writers, unknown>,
    tx: Tx,
    workspaceId: string,
    at: Date,
    cause: HubEvent | null,
    onEmit: () => void,
    tally: HubTally = () => undefined,
  ): ApplyCtx<Tx, Writers> {
    return {
      tx,
      workspaceId,
      now: at,
      emit: emitter(listener, tx, workspaceId, cause, onEmit),
      writers: deps.writers(tx, tally),
      tally,
    };
  }

  // ---------------------------------------------------------------------------------------------
  // Dispatch (spec 8.1).

  /** The listeners an event goes to: those whose events include its type, by subject key. */
  function routesOf(row: StoredEvent): DeliveryRoute[] {
    const listening = deps.listeners.filter((listener) =>
      listener.events.some((type) => type === row.type),
    );

    if (listening.length === 0) return [];

    const decoded = decodeEvent(row);
    // An event that does not decode still gets its deliveries; each fails with `invalid`.
    const event = Result.isSuccess(decoded) ? decoded.success : null;

    return listening.map((listener) => ({
      listener: listener.id,
      subjectKey: event ? subjectKeyOf(listener, event) : (row.subjectId ?? row.id),
    }));
  }

  /**
   * Claims pages of events: plans their workflow runs, writes one delivery per listener, and
   * marks them processed, each page in one transaction. After each commit it queues the runs
   * (only while the engine is on) and one `deliver` job per key.
   */
  async function dispatch() {
    const summary = { events: 0, runs: 0, deliveries: 0, checkRuns: 0 };

    for (let page = 0; page < MAX_EVENT_PAGES; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each page claims what the last one left.
      const claimed = await store.claimEvents(
        EVENT_BATCH,
        (event, listening) => planEvent(event, listening, deps.newId),
        routesOf,
        (event, check) => planCheckRun(event, check, deps.newId),
      );

      const { runs } = deps;

      // oxlint-disable-next-line no-await-in-loop -- after the commit, then the next page.
      await queued("a run's job", runs ? claimed.runs.map((run) => runs.run(run.id)) : []);
      // oxlint-disable-next-line no-await-in-loop -- as above.
      await queued(
        "a deliver job",
        claimed.deliveries.map((key) => jobs.deliver(key, DELIVER_DELAY_MS)),
      );

      summary.events += claimed.events.length;
      summary.runs += claimed.runs.length;
      summary.deliveries += claimed.deliveries.length;
      summary.checkRuns += claimed.checkRuns;

      if (claimed.events.length < EVENT_BATCH) break;
    }

    return summary;
  }

  // ---------------------------------------------------------------------------------------------
  // Delivery (spec 8.1, 8.7).

  function logFailure(key: DeliveryKey, rows: readonly ClaimedDelivery[], failure: Failure) {
    for (const row of rows)
      deps.log(
        `hub: ${keyText(key)} failed for event ${row.event.id}: ${failure.code}: ${failure.message}`,
      );
  }

  /**
   * `prepare` outside a transaction, then `apply`, the done marks and the runs in one. The runs
   * that have added steps go to the engine after the commit.
   */
  async function applyRows(
    listener: HubListener<Tx, Writers, unknown>,
    key: DeliveryKey,
    rows: readonly Delivery[],
    lease: Date,
    at: Date,
  ): Promise<"done" | "lost"> {
    const events = rows.map((entry) => entry.event);

    const prepared = listener.prepare
      ? await settle(listener.prepare(events, { workspaceId: key.workspaceId, now: at }))
      : undefined;

    let emitted = 0;

    const completion = await store.completeDeliveries(
      rows.map((entry) => entry.row.id),
      lease,
      async (tx) => {
        // A retry of the transaction counts from nothing.
        emitted = 0;

        const counts = new Map<TallyKey, number>();

        const tally: HubTally = (name, n = 1) => {
          counts.set(name, (counts.get(name) ?? 0) + n);
        };

        await settle(
          listener.apply(
            events,
            prepared,
            applyCtx(
              listener,
              tx,
              key.workspaceId,
              at,
              causeOf(events),
              () => {
                emitted += 1;
              },
              tally,
            ),
          ),
        );

        return summaryOf(rows.length, counts, emitted);
      },
    );

    if (completion.kind === "lost") return "lost";

    if (emitted > 0) await wake();

    const { runs } = deps;

    await queued("a run's job", runs ? completion.handedOff.map((runId) => runs.run(runId)) : []);

    return "done";
  }

  /** One row on its own: its outcome, or its failure. */
  async function applySingle(
    listener: HubListener<Tx, Writers, unknown>,
    key: DeliveryKey,
    entry: Delivery,
    lease: Date,
    at: Date,
  ): Promise<"done" | "lost" | Failure> {
    try {
      return await applyRows(listener, key, [entry], lease, at);
    } catch (cause) {
      return failureOf(caught(cause));
    }
  }

  /**
   * One key's batch. When a batch of several rows fails, they run one by one in order: the rows
   * before the failing one are done, it backs off, and the rows after it wait behind it.
   */
  async function deliverRows(
    listener: HubListener<Tx, Writers, unknown>,
    key: DeliveryKey,
    rows: readonly Delivery[],
    lease: Date,
    at: Date,
  ): Promise<"done" | "failed" | "lost"> {
    let failure: Failure;

    try {
      return await applyRows(listener, key, rows, lease, at);
    } catch (cause) {
      failure = failureOf(caught(cause));
    }

    if (rows.length > 1 && failure.code !== "agent_off") {
      for (const [index, entry] of rows.entries()) {
        // oxlint-disable-next-line no-await-in-loop -- in order: each waits for the one before.
        const single = await applySingle(listener, key, entry, lease, at);

        if (single === "lost") return "lost";

        if (single === "done") continue;

        const waiting = rows
          .slice(index + 1)
          .map((rest) => waitingOf(rest.row, single, at.getTime()));

        // oxlint-disable-next-line no-await-in-loop -- once, then the batch ends.
        await store.releaseDeliveries(lease, [
          releaseOf(entry.row, single, at.getTime()),
          ...waiting,
        ]);
        logFailure(key, [entry.row], single);

        return "failed";
      }

      return "done";
    }

    await store.releaseDeliveries(
      lease,
      rows.map((entry) => releaseOf(entry.row, failure, at.getTime())),
    );
    logFailure(
      key,
      rows.map((entry) => entry.row),
      failure,
    );

    return "failed";
  }

  /** One `deliver` job: claim the key's due rows, run the listener, queue what follows. */
  async function deliver(key: DeliveryKey): Promise<DeliverOutcome> {
    const listener = byId.get(key.listener);

    // `repair` fails the rows of a listener the registry no longer lists.
    if (!listener) return "unknown";

    const at = new Date(now());
    const lease = new Date(at.getTime() + LEASE_MS);
    const claim = await store.claimDeliveries(key, listener.batch ?? DELIVERY_BATCH, at, lease);

    if (claim.kind === "busy") return "busy";

    if (claim.kind === "idle") {
      if (claim.nextAt) await jobs.deliver(key, Math.max(0, claim.nextAt.getTime() - now()));

      return "idle";
    }

    const valid: Delivery[] = [];
    const invalid: DeliveryRelease[] = [];

    for (const row of claim.rows) {
      const decoded = decodeEvent(row.event);

      if (Result.isSuccess(decoded)) {
        valid.push({ row, event: decoded.success });
        continue;
      }

      invalid.push({
        id: row.id,
        status: "failed",
        attempts: row.attempts,
        nextAttemptAt: at,
        errorCode: "invalid",
        error: decoded.failure.slice(0, ERROR_LENGTH),
        run: { status: "failed", error: runErrorOf({ code: "invalid", message: decoded.failure }) },
      });
      logFailure(key, [row], { code: "invalid", message: decoded.failure });
    }

    if (invalid.length > 0) await store.releaseDeliveries(claim.lease, invalid);

    const outcome =
      valid.length > 0 ? await deliverRows(listener, key, valid, claim.lease, at) : "done";

    if (outcome === "lost") deps.log(`hub: ${keyText(key)} lost its lease`);

    const next = await store.nextAttempt(key);

    if (next) await jobs.deliver(key, Math.max(0, next.getTime() - now()));

    return outcome;
  }

  // ---------------------------------------------------------------------------------------------
  // Repair, reconcile and the clock (spec 8.5, 8.7, 8.8, 8.9).

  /**
   * The minute job: ended leases back to pending, paused rows of checks no longer paused back to
   * pending, rows of unknown listeners failed, due keys queued, reconciles for listeners whose
   * version rose, and the prune.
   */
  async function repair() {
    const at = new Date(now());
    const leases = await store.expireLeases(at);
    const unpaused = await store.unpauseDeliveries(at);
    const unknown = await store.failUnknownListeners([...byId.keys()], at);
    const due = await store.dueKeys(at, DUE_KEYS_PER_REPAIR);

    await queued(
      "a deliver job",
      due.map((key) => jobs.deliver(key, 0)),
    );

    const stale = await store.staleListenerStates(
      deps.listeners.flatMap((listener) =>
        listener.reconcile ? [{ listener: listener.id, version: listener.version }] : [],
      ),
      RECONCILES_PER_REPAIR,
    );

    await queued(
      "a reconcile job",
      stale.map((state) => jobs.reconcile(state, false, `v${state.version}`)),
    );

    const pruned = await store.prune(
      new Date(at.getTime() - DONE_RETENTION_MS),
      new Date(at.getTime() - FAILED_RETENTION_MS),
      new Date(at.getTime() - DONE_RETENTION_MS),
    );

    return { leases, unpaused, unknown, due: due.length, reconciles: stale.length, pruned };
  }

  /**
   * Rebuilds one listener's output for one workspace in one transaction, and records its version
   * (spec 8.8). A listener without `reconcile` only records the version.
   */
  async function reconcile(listenerId: string, workspaceId: string, isDaily: boolean) {
    const listener = byId.get(listenerId);

    if (!listener) return false;

    // A paused check waits: its resume reconciles (ADR 0057).
    if (await store.checkPaused(workspaceId, listener.id)) return false;

    const at = new Date(now());
    let emitted = 0;

    await store.reconcileIn(
      { listener: listener.id, workspaceId, version: listener.version },
      isDaily,
      at,
      async (tx) => {
        if (!listener.reconcile) return;

        await settle(
          listener.reconcile(
            workspaceId,
            applyCtx(listener, tx, workspaceId, at, null, () => {
              emitted += 1;
            }),
          ),
        );
      },
    );

    if (emitted > 0) await wake();

    return true;
  }

  /**
   * After a resume committed (ADR 0057): a `deliver` job per key with pending rows, so the rows
   * that waited run in order, and a reconcile of the listener in the workspace.
   */
  async function resumed(workspaceId: string, listenerId: string) {
    const listener = byId.get(listenerId);

    if (!listener) return 0;

    const keys = await store.pendingKeys(workspaceId, listener.id);

    await queued(
      "a deliver job",
      keys.map((key) => jobs.deliver(key, 0)),
    );
    await queued("a reconcile job", [
      jobs.reconcile(
        { listener: listener.id, workspaceId, version: listener.version },
        false,
        `resume.${now()}`,
      ),
    ]);

    return keys.length;
  }

  /** At 03:00 UTC: a reconcile of every daily listener in every workspace. */
  async function daily() {
    const listeners = deps.listeners.filter((listener) => listener.daily && listener.reconcile);

    if (listeners.length === 0) return 0;

    const day = new Date(now()).toISOString().slice(0, 10);
    const workspaces = await store.workspaces();

    await queued(
      "a reconcile job",
      listeners.flatMap((listener) =>
        workspaces.map((workspaceId) =>
          jobs.reconcile(
            { listener: listener.id, workspaceId, version: listener.version },
            true,
            `day:${day}`,
          ),
        ),
      ),
    );

    return listeners.length * workspaces.length;
  }

  /** Every 5 minutes: the time columns' moments of the last hour become events (spec 8.9). */
  async function clock() {
    const to = new Date(now());
    const from = new Date(to.getTime() - CLOCK_WINDOW_MS);

    const events = planClock(
      await store.clockRows(from, to),
      await store.dayWorkspaces(),
      from,
      to,
    );

    if (events.length === 0) return 0;

    const inserted = await store.insertEvents(
      events.map((event) => outboxRow(event, deps.newId("workflow_event"))),
    );

    if (inserted > 0) await wake();

    return inserted;
  }

  return {
    recordIn,
    recordNow,
    wake,
    dispatch,
    deliver,
    repair,
    reconcile,
    resumed,
    daily,
    clock,
  };
}

export type HubCore = ReturnType<typeof makeHub>;
