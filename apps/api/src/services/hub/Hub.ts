import { createId, ID_PREFIXES } from "@comp/core/ids";
import { gatewayJev } from "@comp/memory/jev-gateway";
import { Config, Context, Effect, Layer, Option, Redacted } from "effect";
import { AppConfig } from "../../config.ts";
import { complianceFilesOf } from "../compliance/files.ts";
import { Database } from "../Database.ts";
import { Kv } from "../Kv.ts";
import { Postgres } from "../Postgres.ts";
import type { DbTx } from "../txid.ts";
import { type CheckId, SCAN_CHECK_ID } from "@comp/workflows/checks";
import { makeProvisioning } from "../workflow-provision.ts";
import { eveAgentSessions } from "../workflow-sessions.ts";
import { pgWorkflowStore } from "../workflow-store-pg.ts";
import { WorkflowQueue } from "../WorkflowQueue.ts";
import { createHubQueue, startHubWorker, upsertHubSchedulers } from "./hub-bullmq.ts";
import { pgHubStore } from "./hub-store-pg.ts";
import type { HubRecordInput } from "./hub-store.ts";
import { makeHub } from "./hub-core.ts";
import { hubListeners } from "./listeners/index.ts";
import { gatewayTaskWordsWriter } from "./listeners/task-words.ts";
import { gatewayReportReader } from "./listeners/vendor-reports.ts";
import { hubWriters } from "./writers/index.ts";

/**
 * The hub as an Effect service (ADR 0054, spec 8). It owns the `workflow_event` outbox and the
 * `hub` queue: writes record events in their own transaction (`record`, or `RecordTx.event`) and
 * call `wake()` after the commit. Dispatch plans workflow runs and fans events out to the
 * listeners of `hubListeners`. It runs whether or not `AGENT_PROXY_SECRET` is set; without it,
 * planned runs wait `queued` until the engine starts.
 *
 * Each listener is the built-in step of a system workflow (ADR 0057): every delivery is a run of
 * the workspace's `check:<listener>` workflow, and pausing that workflow holds its deliveries.
 * The hub also provisions the system workflows: a new workspace's `provision` job, and every
 * workspace at its start.
 */
export interface HubService {
  /** Records one event in the write's own transaction, so it exists only if the write commits. */
  readonly record: (tx: DbTx, event: HubRecordInput) => Promise<void>;
  /** Records events that no write of ours carries (`member.joined`), then wakes dispatch. */
  readonly recordNow: (events: readonly HubRecordInput[]) => Promise<void>;
  /** After the commit: the deduplicated `dispatch` job. Never fails the caller. */
  readonly wake: () => void;
  /** Queues the workspace's `provision` job: its system workflows (ADR 0057). */
  readonly provision: (workspaceId: string) => Promise<void>;
  /**
   * After a resume of a check committed (ADR 0057): its held deliveries run in order, and its
   * listener reconciles the workspace. Nothing to do for the scan check: due connections scan at
   * the next tick. Never fails the caller.
   */
  readonly resumed: (workspaceId: string, check: CheckId) => Promise<void>;
}

const log = (message: string, cause?: unknown) =>
  void Effect.runFork(Effect.logWarning(message, cause));

/** The model that names hub tasks through the AI Gateway (ADR 0059). */
const TaskWordsModel = Config.String("TASK_WORDS_MODEL").pipe(
  Config.withDefault("anthropic/claude-haiku-5.5"),
);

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
      const taskWordsModel = yield* TaskWordsModel;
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
        // Without the gateway key hub tasks keep the fixed words of their kind.
        taskWords: {
          db,
          writer: Option.match(gateway, {
            onSome: (apiKey) => gatewayTaskWordsWriter({ apiKey, model: taskWordsModel }),
            onNone: () => null,
          }),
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

      const provisioning = makeProvisioning({
        store: pgWorkflowStore(pool, () => createId(ID_PREFIXES.workflow_event)),
        kv,
        newId: (kind) => createId(ID_PREFIXES[kind]),
        now: Date.now,
        log,
      });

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
              provision: async (workspaceId) => {
                await provisioning.provisionWorkspace(workspaceId);
              },
            },
            log,
          ),
        ),
        (worker) => Effect.promise(() => worker.close()),
      );

      yield* Effect.promise(() => upsertHubSchedulers(queue));

      // The system workflows of every workspace, once per preset version (ADR 0057), off the
      // start path.
      yield* Effect.promise(() =>
        provisioning
          .provisionAll()
          .catch((cause: unknown) => log("hub: startup provisioning failed", cause)),
      ).pipe(Effect.delay("3 seconds"), Effect.forkScoped);

      const wake = () => {
        void hub.wake();
      };

      return Hub.of({
        record: (tx, event) => hub.recordIn(tx, event),
        recordNow: async (events) => {
          await hub.recordNow(events);
        },
        wake,
        provision: (workspaceId) => jobs.provision(workspaceId),
        resumed: async (workspaceId, check) => {
          if (check === SCAN_CHECK_ID) return;

          await hub
            .resumed(workspaceId, check)
            .catch((cause: unknown) => log(`hub: resume of ${check} in ${workspaceId}`, cause));
        },
      });
    }),
  ).pipe(Layer.provide([Postgres.layer, Database.layer, WorkflowQueue.layer, Kv.layer]));
}
