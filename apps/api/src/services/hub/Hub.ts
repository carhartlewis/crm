import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { AppConfig } from "../../config.ts";
import { Database } from "../Database.ts";
import { Postgres } from "../Postgres.ts";
import type { DbTx } from "../txid.ts";
import { WorkflowQueue } from "../WorkflowQueue.ts";
import { createHubQueue, startHubWorker, upsertHubSchedulers } from "./hub-bullmq.ts";
import { pgHubStore } from "./hub-store-pg.ts";
import type { HubRecordInput } from "./hub-store.ts";
import { makeHub } from "./hub-core.ts";
import { LISTENERS } from "./listeners/index.ts";
import { hubWriters } from "./writers/index.ts";

/**
 * The hub as an Effect service (ADR 0054, spec 8). It owns the `workflow_event` outbox and the
 * `hub` queue: writes record events in their own transaction (`record`, or `RecordTx.event`) and
 * call `wake()` after the commit. Dispatch plans workflow runs and fans events out to the
 * listeners of `LISTENERS`. It runs whether or not `AGENT_PROXY_SECRET` is set; without it,
 * planned runs wait `queued` until the engine starts.
 */
export interface HubService {
  /** Records one event in the write's own transaction, so it exists only if the write commits. */
  readonly record: (tx: DbTx, event: HubRecordInput) => Promise<void>;
  /** Records events that no write of ours carries (`member.joined`), then wakes dispatch. */
  readonly recordNow: (events: readonly HubRecordInput[]) => Promise<void>;
  /** After the commit: the deduplicated `dispatch` job. Never fails the caller. */
  readonly wake: () => void;
}

const log = (message: string, cause?: unknown) =>
  void Effect.runFork(Effect.logWarning(message, cause));

export class Hub extends Context.Service<Hub, HubService>()("@comp/api/services/Hub") {
  static readonly layer = Layer.effect(
    Hub,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const pool = yield* Postgres;
      const db = yield* Database;
      const workflows = yield* WorkflowQueue;
      const redisUrl = Redacted.value(config.redisUrl);

      const { queue, jobs } = yield* Effect.acquireRelease(
        Effect.sync(() => createHubQueue(redisUrl)),
        ({ queue: open }) => Effect.promise(() => open.close()),
      );

      const hub = makeHub({
        store: pgHubStore(pool, db, () => createId(ID_PREFIXES.hub_delivery)),
        listeners: LISTENERS,
        writers: hubWriters,
        jobs,
        // Without the agent secret the engine is off: runs stay `queued`, and its reaper queues
        // them once it starts.
        runs: Option.isSome(config.agentProxySecret)
          ? { run: (runId) => workflows.run(runId) }
          : null,
        newId: (kind) => createId(ID_PREFIXES[kind]),
        now: Date.now,
        log,
      });

      // Closing the worker lets running jobs finish first.
      yield* Effect.acquireRelease(
        Effect.promise(() =>
          startHubWorker(
            redisUrl,
            queue,
            config.hubConcurrency,
            {
              dispatch: async () => {
                await hub.dispatch();
              },
              deliver: async (key) => {
                await hub.deliver(key);
              },
              repair: async () => {
                await hub.repair();
              },
              clock: async () => {
                await hub.clock();
              },
              reconcile: async (listener, workspaceId, daily) => {
                await hub.reconcile(listener, workspaceId, daily);
              },
              daily: async () => {
                await hub.daily();
              },
            },
            log,
          ),
        ),
        (worker) => Effect.promise(() => worker.close()),
      );

      yield* Effect.promise(() => upsertHubSchedulers(queue));

      const wake = () => {
        void hub.wake();
      };

      return Hub.of({
        record: (tx, event) => hub.recordIn(tx, event),
        recordNow: async (events) => {
          await hub.recordNow(events);
        },
        wake,
      });
    }),
  ).pipe(Layer.provide([Postgres.layer, Database.layer, WorkflowQueue.layer]));
}
