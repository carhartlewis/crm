/**
 * Delivery (ADR 0054, spec 8.1, 8.7): one `deliver` job claims a key's due rows, runs the
 * listener, and ends each row done, backed off or failed, with its run (spec 10.2).
 */
import { decodeEvent, type HubEvent } from "@comp/core/events";
import type { TallyKey } from "@comp/core/events/listener";
import { Cause, Clock, Effect, Result } from "effect";
import type { StoreError } from "../../../platform/failures.ts";
import type { RegisteredListener } from "../listener.ts";
import type { ClaimedDelivery, DeliveryKey, DeliveryRelease } from "../hub-store.ts";
import { applyCtx, type HubEnv, type HubTally, runJobs, wakeDispatch } from "./context.ts";
import {
  causeOf,
  type DeliverOutcome,
  DELIVERY_BATCH,
  type Failure,
  failureOfCause,
  invalidOf,
  keyText,
  LEASE_MS,
  releaseOf,
  summaryOf,
  waitingOf,
} from "./rules.ts";

/** A claimed row with its decoded event. */
interface Delivery {
  readonly row: ClaimedDelivery;
  readonly event: HubEvent;
}

const logFailure = (key: DeliveryKey, rows: readonly ClaimedDelivery[], failure: Failure) =>
  Effect.forEach(
    rows,
    (row) =>
      Effect.logWarning(
        `hub: ${keyText(key)} failed for event ${row.event.id}: ${failure.code}: ${failure.message}`,
      ),
    { discard: true },
  );

/**
 * `prepare` outside a transaction, then `apply`, the done marks and the runs in one. The runs
 * that have added steps go to the engine after the commit.
 */
const applyRows = Effect.fnUntraced(function* (
  env: HubEnv,
  listener: RegisteredListener,
  key: DeliveryKey,
  rows: readonly Delivery[],
  lease: Date,
  at: Date,
) {
  const events = rows.map((entry) => entry.event);

  const prepared = listener.prepare
    ? yield* listener.prepare(events, { workspaceId: key.workspaceId, now: at })
    : undefined;

  let emitted = 0;

  const completion = yield* env.store.completeDeliveries(
    rows.map((entry) => entry.row.id),
    lease,
    (tx) =>
      Effect.suspend(() => {
        // A retry of the transaction counts from nothing.
        emitted = 0;

        const counts = new Map<TallyKey, number>();

        const tally: HubTally = (name, n = 1) => {
          counts.set(name, (counts.get(name) ?? 0) + n);
        };

        const ctx = applyCtx(
          env,
          listener,
          tx,
          key.workspaceId,
          at,
          causeOf(events),
          () => {
            emitted += 1;
          },
          tally,
        );

        return listener
          .apply(events, prepared, ctx)
          .pipe(Effect.map(() => summaryOf(rows.length, counts, emitted)));
      }),
  );

  if (completion.kind === "lost") return "lost" as const;

  if (emitted > 0) yield* wakeDispatch(env);

  yield* runJobs(env, completion.handedOff);

  return "done" as const;
});

/** Rows applied together: their outcome, or how they failed (an interruption stays one). */
const attempt = (
  env: HubEnv,
  listener: RegisteredListener,
  key: DeliveryKey,
  rows: readonly Delivery[],
  lease: Date,
  at: Date,
): Effect.Effect<"done" | "lost" | Failure> =>
  applyRows(env, listener, key, rows, lease, at).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(failureOfCause(cause)),
    ),
  );

/**
 * One key's batch. When a batch of several rows fails, they run one by one in order: the rows
 * before the failing one are done, it backs off, and the rows after it wait behind it.
 */
const deliverRows = Effect.fnUntraced(function* (
  env: HubEnv,
  listener: RegisteredListener,
  key: DeliveryKey,
  rows: readonly Delivery[],
  lease: Date,
  at: Date,
): Effect.fn.Return<"done" | "failed" | "lost", StoreError> {
  const first = yield* attempt(env, listener, key, rows, lease, at);

  if (first === "done" || first === "lost") return first;

  const failure = first;

  if (rows.length > 1 && failure.code !== "agent_off") {
    for (const [index, entry] of rows.entries()) {
      const single = yield* attempt(env, listener, key, [entry], lease, at);

      if (single === "lost") return "lost";

      if (single === "done") continue;

      const waiting = rows
        .slice(index + 1)
        .map((rest) => waitingOf(rest.row, single, at.getTime()));

      yield* env.store.releaseDeliveries(lease, [
        releaseOf(entry.row, single, at.getTime()),
        ...waiting,
      ]);
      yield* logFailure(key, [entry.row], single);

      return "failed";
    }

    return "done";
  }

  yield* env.store.releaseDeliveries(
    lease,
    rows.map((entry) => releaseOf(entry.row, failure, at.getTime())),
  );
  yield* logFailure(
    key,
    rows.map((entry) => entry.row),
    failure,
  );

  return "failed";
});

/** The wait until `next`, from now. */
const delayUntil = (next: Date) =>
  Effect.map(Clock.currentTimeMillis, (now) => Math.max(0, next.getTime() - now));

/** One `deliver` job: claim the key's due rows, run the listener, queue what follows. */
export const deliver = Effect.fnUntraced(function* (
  env: HubEnv,
  key: DeliveryKey,
): Effect.fn.Return<DeliverOutcome, StoreError> {
  const listener = env.byId.get(key.listener);

  // `repair` fails the rows of a listener the registry no longer lists.
  if (!listener) return "unknown";

  const at = new Date(yield* Clock.currentTimeMillis);
  const lease = new Date(at.getTime() + LEASE_MS);
  const claim = yield* env.store.claimDeliveries(key, listener.batch ?? DELIVERY_BATCH, at, lease);

  if (claim.kind === "busy") return "busy";

  if (claim.kind === "idle") {
    if (claim.nextAt) yield* env.queue.deliver(key, yield* delayUntil(claim.nextAt));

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

    invalid.push(invalidOf(row, decoded.failure, at));
    yield* logFailure(key, [row], { code: "invalid", message: decoded.failure });
  }

  if (invalid.length > 0) yield* env.store.releaseDeliveries(claim.lease, invalid);

  const outcome =
    valid.length > 0 ? yield* deliverRows(env, listener, key, valid, claim.lease, at) : "done";

  if (outcome === "lost") yield* Effect.logWarning(`hub: ${keyText(key)} lost its lease`);

  const next = yield* env.store.nextAttempt(key);

  if (next) yield* env.queue.deliver(key, yield* delayUntil(next));

  return outcome;
});
