import type { ListenerError } from "@comp/core/events/listener";
import { SCAN_CHECK_ID } from "@comp/workflows/checks";
import { Context, Effect, Layer } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { makeRunner } from "../../platform/runtime.ts";
import type { DbTx } from "../../platform/txid.ts";
import { type HubEnv, wakeDispatch } from "./core/context.ts";
import { deliver as deliverKey } from "./core/delivery.ts";
import { dispatch as dispatchPages, recordIn, recordNow as recordEvents } from "./core/dispatch.ts";
import {
  clock as clockPass,
  daily as dailyPass,
  reconcile as reconcileListener,
  repair as repairPass,
  resumed as resumeListener,
} from "./core/maintenance.ts";
import type { DeliverOutcome } from "./core/rules.ts";
import { HubQueue } from "./hub-queue.ts";
import { HubRegistry } from "./hub-registry.ts";
import { type DeliveryKey, type HubRecordInput, HubStore, type Pruned } from "./hub-store.ts";

/**
 * The hub as an Effect service (ADR 0054, spec 8). It owns the `workflow_event` outbox and the
 * `hub` queue: writes record events in their own transaction (`record`, or `RecordTx.event`) and
 * call `wake()` after the commit. Dispatch plans workflow runs and fans events out to the
 * listeners of `HubRegistry`. It runs whether or not `AGENT_PROXY_SECRET` is set; without it,
 * planned runs wait `queued` until the engine starts.
 *
 * Each listener is the built-in step of a system workflow (ADR 0057): every delivery is a run of
 * the workspace's `check:<listener>` workflow, and pausing that workflow holds its deliveries.
 * `HubWorker` runs the jobs below; retry state lives in Postgres, so every job may run twice.
 */
export interface HubService {
  /** Records one event in the write's own transaction, so it exists only if the write commits. */
  readonly record: (tx: DbTx, event: HubRecordInput) => Effect.Effect<void>;
  /** Records events that no write of ours carries (`member.joined`), then wakes dispatch. */
  readonly recordNow: (events: readonly HubRecordInput[]) => Effect.Effect<number>;
  /** After the commit: the deduplicated `dispatch` job. Never fails the caller. */
  readonly wake: () => Effect.Effect<void>;
  /** Queues the workspace's `provision` job: its system workflows (ADR 0057). */
  readonly provision: (workspaceId: string) => Effect.Effect<void>;
  /**
   * After a resume of a check committed (ADR 0057): its held deliveries run in order, and its
   * listener reconciles the workspace. Nothing to do for the scan check: due connections scan at
   * the next tick. The number of keys queued; never fails the caller.
   */
  readonly resumed: (workspaceId: string, check: string) => Effect.Effect<number>;

  // The jobs (spec 8.1, 8.5, 8.7, 8.8, 8.9).

  /** Claims events, plans their runs and writes their deliveries, page by page. */
  readonly dispatch: () => Effect.Effect<{
    events: number;
    runs: number;
    deliveries: number;
    checkRuns: number;
  }>;
  /** Runs one key's due deliveries. */
  readonly deliver: (key: DeliveryKey) => Effect.Effect<DeliverOutcome>;
  /** The minute job: leases, paused rows, unknown listeners, due keys, reconciles, the prune. */
  readonly repair: () => Effect.Effect<{
    leases: number;
    unpaused: number;
    unknown: number;
    due: number;
    reconciles: number;
    pruned: Pruned;
  }>;
  /**
   * Rebuilds one listener's output for one workspace; false when it waits or is unknown. A
   * listener's failure rolls the rebuild back and fails the job.
   */
  readonly reconcile: (
    listener: string,
    workspaceId: string,
    daily: boolean,
  ) => Effect.Effect<boolean, ListenerError>;
  /** Queues a reconcile of every daily listener in every workspace. */
  readonly daily: () => Effect.Effect<number>;
  /** Records the time columns' events of the last hour. */
  readonly clock: () => Effect.Effect<number>;
}

export class Hub extends Context.Service<Hub, HubService>()("@comp/api/hub/Hub") {
  /** Needs `HubStore`, `HubQueue` and `HubRegistry`: their layers in the app, doubles in tests. */
  static readonly layer = Layer.effect(
    Hub,
    Effect.gen(function* () {
      const { listeners, writers } = yield* HubRegistry;
      const runner = yield* makeRunner();

      const env: HubEnv = {
        store: yield* HubStore,
        queue: yield* HubQueue,
        listeners,
        byId: new Map(listeners.map((listener) => [listener.id, listener])),
        writers,
        runner,
      };

      const record = Effect.fn("Hub.record")(function* (tx: DbTx, event: HubRecordInput) {
        yield* recordIn(env, tx, event);
      }, dieOnStoreError);

      const recordNow = Effect.fn("Hub.recordNow")(function* (events: readonly HubRecordInput[]) {
        return yield* recordEvents(env, events);
      }, dieOnStoreError);

      const wake = Effect.fn("Hub.wake")(function* () {
        yield* wakeDispatch(env);
      });

      const provision = Effect.fn("Hub.provision")(function* (workspaceId: string) {
        yield* env.queue.provision(workspaceId);
      }, dieOnStoreError);

      const resumed = Effect.fn("Hub.resumed")(function* (workspaceId: string, check: string) {
        if (check === SCAN_CHECK_ID) return 0;

        return yield* resumeListener(env, workspaceId, check).pipe(
          Effect.catch((cause) =>
            Effect.as(Effect.logWarning(`hub: resume of ${check} in ${workspaceId}`, cause), 0),
          ),
        );
      });

      const dispatch = Effect.fn("Hub.dispatch")(function* () {
        return yield* dispatchPages(env);
      }, dieOnStoreError);

      const deliver = Effect.fn("Hub.deliver")(function* (key: DeliveryKey) {
        return yield* deliverKey(env, key);
      }, dieOnStoreError);

      const repair = Effect.fn("Hub.repair")(function* () {
        return yield* repairPass(env);
      }, dieOnStoreError);

      const reconcile = Effect.fn("Hub.reconcile")(function* (
        listener: string,
        workspaceId: string,
        daily: boolean,
      ) {
        return yield* reconcileListener(env, listener, workspaceId, daily);
      }, dieOnStoreError);

      const daily = Effect.fn("Hub.daily")(function* () {
        return yield* dailyPass(env);
      }, dieOnStoreError);

      const clock = Effect.fn("Hub.clock")(function* () {
        return yield* clockPass(env);
      }, dieOnStoreError);

      return Hub.of({
        record,
        recordNow,
        wake,
        provision,
        resumed,
        dispatch,
        deliver,
        repair,
        reconcile,
        daily,
        clock,
      });
    }),
  );
}
