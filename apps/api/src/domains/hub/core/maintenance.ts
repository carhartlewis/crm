/** Repair, reconcile, resume, the daily pass and the clock (ADR 0054, spec 8.5, 8.7, 8.8, 8.9). */
import { Clock, Effect } from "effect";
import { CLOCK_WINDOW_MS, planClock } from "../clock.ts";
import { outboxRow } from "../outbox.ts";
import { applyCtx, type HubEnv, newId, queued, wakeDispatch } from "./context.ts";
import {
  DONE_RETENTION_MS,
  DUE_KEYS_PER_REPAIR,
  FAILED_RETENTION_MS,
  RECONCILES_PER_REPAIR,
} from "./rules.ts";

const nowDate = Effect.map(Clock.currentTimeMillis, (millis) => new Date(millis));

/**
 * The minute job: ended leases back to pending, paused rows of checks no longer paused back to
 * pending, rows of unknown listeners failed, due keys queued, reconciles for listeners whose
 * version rose, and the prune.
 */
export const repair = Effect.fnUntraced(function* (env: HubEnv) {
  const { store, queue } = env;
  const at = yield* nowDate;
  const leases = yield* store.expireLeases(at);
  const unpaused = yield* store.unpauseDeliveries(at);
  const unknown = yield* store.failUnknownListeners([...env.byId.keys()], at);
  const due = yield* store.dueKeys(at, DUE_KEYS_PER_REPAIR);

  yield* queued(
    "a deliver job",
    due.map((key) => queue.deliver(key, 0)),
  );

  const stale = yield* store.staleListenerStates(
    env.listeners.flatMap((listener) =>
      listener.reconcile ? [{ listener: listener.id, version: listener.version }] : [],
    ),
    RECONCILES_PER_REPAIR,
  );

  yield* queued(
    "a reconcile job",
    stale.map((state) => queue.reconcile(state, false, `v${state.version}`)),
  );

  const pruned = yield* store.prune(
    new Date(at.getTime() - DONE_RETENTION_MS),
    new Date(at.getTime() - FAILED_RETENTION_MS),
    new Date(at.getTime() - DONE_RETENTION_MS),
  );

  return { leases, unpaused, unknown, due: due.length, reconciles: stale.length, pruned };
});

/**
 * Rebuilds one listener's output for one workspace in one transaction, and records its version
 * (spec 8.8). A listener without `reconcile` only records the version.
 */
export const reconcile = Effect.fnUntraced(function* (
  env: HubEnv,
  listenerId: string,
  workspaceId: string,
  isDaily: boolean,
) {
  const listener = env.byId.get(listenerId);

  if (!listener) return false;

  // A paused check waits: its resume reconciles (ADR 0057).
  if (yield* env.store.checkPaused(workspaceId, listener.id)) return false;

  const at = yield* nowDate;
  let emitted = 0;

  yield* env.store.reconcileIn(
    { listener: listener.id, workspaceId, version: listener.version },
    isDaily,
    at,
    (tx) =>
      listener.reconcile
        ? listener.reconcile(
            workspaceId,
            applyCtx(env, listener, tx, workspaceId, at, null, () => {
              emitted += 1;
            }),
          )
        : Effect.void,
  );

  if (emitted > 0) yield* wakeDispatch(env);

  return true;
});

/**
 * After a resume committed (ADR 0057): a `deliver` job per key with pending rows, so the rows
 * that waited run in order, and a reconcile of the listener in the workspace.
 */
export const resumed = Effect.fnUntraced(function* (
  env: HubEnv,
  workspaceId: string,
  listenerId: string,
) {
  const listener = env.byId.get(listenerId);

  if (!listener) return 0;

  const keys = yield* env.store.pendingKeys(workspaceId, listener.id);

  yield* queued(
    "a deliver job",
    keys.map((key) => env.queue.deliver(key, 0)),
  );
  yield* queued("a reconcile job", [
    env.queue.reconcile(
      { listener: listener.id, workspaceId, version: listener.version },
      false,
      `resume.${yield* Clock.currentTimeMillis}`,
    ),
  ]);

  return keys.length;
});

/** At 03:00 UTC: a reconcile of every daily listener in every workspace. */
export const daily = Effect.fnUntraced(function* (env: HubEnv) {
  const listeners = env.listeners.filter((listener) => listener.daily && listener.reconcile);

  if (listeners.length === 0) return 0;

  const day = (yield* nowDate).toISOString().slice(0, 10);
  const workspaces = yield* env.store.workspaces();

  yield* queued(
    "a reconcile job",
    listeners.flatMap((listener) =>
      workspaces.map((workspaceId) =>
        env.queue.reconcile(
          { listener: listener.id, workspaceId, version: listener.version },
          true,
          `day:${day}`,
        ),
      ),
    ),
  );

  return listeners.length * workspaces.length;
});

/** Every 5 minutes: the time columns' moments of the last hour become events (spec 8.9). */
export const clock = Effect.fnUntraced(function* (env: HubEnv) {
  const to = yield* nowDate;
  const from = new Date(to.getTime() - CLOCK_WINDOW_MS);

  const events = planClock(
    yield* env.store.clockRows(from, to),
    yield* env.store.dayWorkspaces(),
    from,
    to,
  );

  if (events.length === 0) return 0;

  const inserted = yield* env.store.insertEvents(
    events.map((event) => outboxRow(event, newId("workflow_event"))),
  );

  if (inserted > 0) yield* wakeDispatch(env);

  return inserted;
});
