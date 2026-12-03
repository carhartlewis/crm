import { createId, ID_PREFIXES } from "@comp/core/ids";
import { gatewayJev } from "@comp/memory/jev-gateway";
import { Config, Context, Effect, Layer, Option, Redacted } from "effect";
import { AppConfig } from "../../config.ts";
import { complianceFilesOf } from "../compliance/files.ts";
import { Database } from "../Database.ts";
import { Kv } from "../Kv.ts";
import { Postgres } from "../Postgres.ts";
import type { DbTx } from "../txid.ts";
import { eveAgentSessions } from "../workflow-sessions.ts";
import { WorkflowQueue } from "../WorkflowQueue.ts";
import { createHubQueue, startHubWorker, upsertHubSchedulers } from "./hub-bullmq.ts";
import { pgHubStore } from "./hub-store-pg.ts";
import type { HubRecordInput } from "./hub-store.ts";
import { makeHub } from "./hub-core.ts";
import { hubListeners } from "./listeners/index.ts";
import { gatewayReportReader } from "./listeners/vendor-reports.ts";
import { hubWriters } from "./writers/index.ts";

/**
 * The hub as an Effect service (ADR 0054, spec 8). It owns the `workflow_event` outbox and the
 * `hub` queue: writes record events in their own transaction (`record`, or `RecordTx.event`) and
 * call `wake()` after the commit. Dispatch plans workflow runs and fans events out to the
 * listeners of `hubListeners`. It runs whether or not `AGENT_PROXY_SECRET` is set; without it,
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

/** The model that reads vendor reports through the AI Gateway (spec 9.3). */
const ReportModel = Config.String("REPORT_MODEL").pipe(
  Config.withDefault("anthropic/claude-haiku-5.5"),
);

export class Hub extends Context.Service<Hub, HubService>()("@comp/api/services/Hub") {
  static readonly layer = Layer.effect(
    Hub,
    Effect.gen(function* () {
      const config = yield* AppConfig;
      const pool = yield* Postgres;
      const db = yield* Database;
      const workflows = yield* WorkflowQueue;
      const kv = yield* Kv;
      const reportModel = yield* ReportModel;
      const redisUrl = Redacted.value(config.redisUrl);

      // Jev links findings and customer requirements, and the gateway reads reports. Without
      // `AI_GATEWAY_API_KEY` findings take the fallback link and reports are marked failed.
      const gateway = Option.map(config.aiGatewayApiKey, Redacted.value);

      const listeners = hubListeners({
        controlLink: {
          db,
          jev: Option.isSome(gateway) ? gatewayJev() : null,
          cache: kv,
          log: (message) => log(message),
        },
        vendorReports: {
          db,
          files: complianceFilesOf(config),
          reader: Option.match(gateway, {
            onSome: (apiKey) => gatewayReportReader({ apiKey, model: reportModel }),
            onNone: () => null,
          }),
          cache: kv,
        },
        // Without the agent secret drift drafts wait with `agent_off`, and start once it is set.
        policyDraft: {
          db,
          sessions: Option.match(config.agentProxySecret, {
            onSome: (secret) => eveAgentSessions(config.agentUrl, Redacted.value(secret)),
            onNone: () => null,
          }),
        },
      });

      const { queue, jobs } = yield* Effect.acquireRelease(
        Effect.sync(() => createHubQueue(redisUrl)),
        ({ queue: open }) => Effect.promise(() => open.close()),
      );

      const hub = makeHub({
        store: pgHubStore(pool, db, () => createId(ID_PREFIXES.hub_delivery)),
        listeners,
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
  ).pipe(Layer.provide([Postgres.layer, Database.layer, WorkflowQueue.layer, Kv.layer]));
}
