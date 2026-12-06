/**
 * Tests only (ADR 0062). `makeTestHub` builds `Hub.layer` over a given store, queue and listener
 * registry, on a `TestClock` that follows the test's `now`, and offers the hub's calls as
 * Promises. `holdOutbox` lets the integration suites that dispatch take turns.
 */
import type { HubListener } from "@comp/core/events/listener";
import { Effect, Layer, Logger, ManagedRuntime } from "effect";
import { TestClock } from "effect/testing";
import { Client } from "pg";
import type { StoreError } from "../../platform/failures.ts";
import type { DbTx } from "../../platform/txid.ts";
import type { HubTally } from "./core/context.ts";
import { HubQueue, type HubQueueService } from "./hub-queue.ts";
import { HubRegistry, type HubRegistryOf, type HubRegistryService } from "./hub-registry.ts";
import {
  type DeliveryKey,
  type HubRecordInput,
  HubStore,
  type HubStoreOf,
  type HubStoreService,
} from "./hub-store.ts";
import { Hub, type HubService } from "./hub.ts";
import type { HubWriters } from "./writers/index.ts";

export interface TestHubOptions<Tx, Writers> {
  readonly store: HubStoreOf<Tx>;
  readonly listeners: readonly HubListener<Tx, Writers, unknown>[];
  readonly writers: (tx: Tx, tally: HubTally) => Writers;
  /** The hub's own jobs; `provision` does nothing unless given. */
  readonly jobs: Pick<HubQueueService, "deliver" | "reconcile" | "wake"> &
    Partial<Pick<HubQueueService, "provision">>;
  /** The engine's `run` jobs; null while the engine is off. */
  readonly runs: { readonly run: (runId: string) => Effect.Effect<void, StoreError> } | null;
  /** The test's clock, set on the `TestClock` before each call (`Date.now` by default). */
  readonly now?: () => number;
  /** Every warning the hub logs, as one line of text. */
  readonly log?: (message: string) => void;
}

export function makeTestHub<Tx, Writers>(options: TestHubOptions<Tx, Writers>) {
  const now = options.now ?? Date.now;
  const { log } = options;

  const queue: HubQueueService = {
    provision: () => Effect.void,
    ...options.jobs,
    run: options.runs ? options.runs.run : null,
  };

  // SAFETY: the hub passes a store's transaction only back to that store and to the listeners
  // and writers given with it, which take the same `Tx`. So the test's `Tx` may stand where the
  // services declare the API's `DbTx`: first both, then the API's.
  const either = options.store as HubStoreOf<Tx | DbTx>;
  // SAFETY: as above.
  const store = either as HubStoreService;

  const registered: HubRegistryOf<Tx, Writers> = {
    listeners: options.listeners,
    writers: options.writers,
  };

  // SAFETY: as above, the listeners and writers get only the store's own `Tx`.
  const anyRegistry = registered as HubRegistryOf<Tx | DbTx, Writers | HubWriters>;
  // SAFETY: as above.
  const registry = anyRegistry as HubRegistryService;

  const logger = log
    ? Logger.layer([
        Logger.make(({ message }) =>
          log(Array.isArray(message) ? message.map(String).join(" ") : String(message)),
        ),
      ])
    : Logger.layer([]);

  const runtime = ManagedRuntime.make(
    Hub.layer.pipe(
      Layer.provide([
        Layer.succeed(HubStore, store),
        Layer.succeed(HubQueue, queue),
        Layer.succeed(HubRegistry, registry),
      ]),
      Layer.provideMerge(Layer.mergeAll(TestClock.layer(), logger)),
    ),
  );

  /** Runs an effect in the hub's runtime, at the test's `now`. */
  const run = <A, E>(effect: Effect.Effect<A, E, Hub>) =>
    runtime.runPromise(TestClock.setTime(now()).pipe(Effect.andThen(effect)));

  /** One of the hub's calls. */
  const call = <A, E>(f: (hub: HubService) => Effect.Effect<A, E>) =>
    run(Effect.flatMap(Effect.service(Hub), f));

  return {
    run,
    dispose: () => runtime.dispose(),
    recordIn: (tx: Tx, input: HubRecordInput) =>
      // SAFETY: `tx` is the store's own transaction, which `Tx` names (see `store` above).
      call((hub) => hub.record(tx as DbTx, input)),
    recordNow: (inputs: readonly HubRecordInput[]) => call((hub) => hub.recordNow(inputs)),
    wake: () => call((hub) => hub.wake()),
    dispatch: () => call((hub) => hub.dispatch()),
    deliver: (key: DeliveryKey) => call((hub) => hub.deliver(key)),
    repair: () => call((hub) => hub.repair()),
    reconcile: (listener: string, workspaceId: string, daily: boolean) =>
      call((hub) => hub.reconcile(listener, workspaceId, daily)),
    resumed: (workspaceId: string, listener: string) =>
      call((hub) => hub.resumed(workspaceId, listener)),
    daily: () => call((hub) => hub.daily()),
    clock: () => call((hub) => hub.clock()),
  };
}

export type TestHub = ReturnType<typeof makeTestHub>;

/**
 * The integration suites that dispatch share one `workflow_event` outbox, and a dispatch routes
 * every workspace's events through its own hub's listeners. So they take turns: each holds this
 * session lock from its start to its end. It is taken in the server's `postgres` database, so a
 * suite that watches its own database's lock waits never sees another suite queue. Returns the
 * release; without a database it holds nothing.
 */
export async function holdOutbox(databaseUrl: string | null) {
  if (databaseUrl === null) return async () => {};

  const url = new URL(databaseUrl);

  url.pathname = "/postgres";

  const client = new Client({ connectionString: url.href });

  await client.connect();
  await client.query("SELECT pg_advisory_lock(hashtext('comp:test:outbox'))");

  return () => client.end();
}
