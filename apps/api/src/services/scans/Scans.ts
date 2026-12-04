import { Invalid } from "@comp/core/api";
import type { ScanTrigger } from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Config, Context, Effect, Layer, Option, Redacted } from "effect";
import { AppConfig } from "../../config.ts";
import {
  callerIn,
  type ComplianceError,
  type HubRecorder,
  invalid,
  notFound,
  Refusal,
} from "../compliance/context.ts";
import { Database } from "../Database.ts";
import { Hub } from "../hub/Hub.ts";
import { Kv } from "../Kv.ts";
import type { Actor } from "../record-writes.ts";
import { type ScanRunner, unavailableRunner } from "./runner.ts";
import { makeScans, ScansPaused } from "./scan-core.ts";
import type { StartedScan } from "./scan-store.ts";
import { pgScanStore } from "./scan-store-pg.ts";
import { createScansQueue, startScansWorker, upsertScansScheduler } from "./scans-bullmq.ts";
import { ScanQueuePort, ScansUnavailable } from "./scans-port.ts";
import { ScanSessionPort } from "./sessions.ts";
import { createVercelRunner, type SandboxSdk } from "./vercel-runner.ts";
import { vercelSandboxSdk } from "./vercel-sdk.ts";
import { Connections } from "../Connections.ts";

/**
 * The scans as an Effect service (spec 9.1.5). It opens the `scans` queue and its worker with
 * `Effect.acquireRelease`, and starts whether or not `AGENT_PROXY_SECRET` is set. Without sandbox
 * credentials its runner is `unavailableRunner`: each scan fails with `scanner_unavailable`, and
 * the vendor sheet shows it.
 */

export interface ScansService {
  /** Queues a scan of a connection, or returns its active scan (`ScanQueuePort`). */
  readonly enqueue: (connectionId: string, trigger: ScanTrigger) => Promise<StartedScan>;
  /**
   * Scan now (`POST /api/connections/:id/scan`, `comp__scan_vendor`): any member, for an active
   * workspace connection of their workspace with a scan.
   */
  readonly scanNow: (
    actor: Actor,
    connectionId: string,
  ) => Effect.Effect<
    { readonly scan_id: string; readonly active: boolean; readonly txid: number },
    ComplianceError
  >;
}

/** Where scans run: Vercel Sandbox, or nothing on a server without its credentials. */
export class ScanRunnerPort extends Context.Service<ScanRunnerPort, ScanRunner>()(
  "@comp/api/services/scans/ScanRunnerPort",
) {
  /**
   * Vercel Sandbox with `VERCEL_TOKEN`, `VERCEL_TEAM_ID` and `VERCEL_PROJECT_ID`; `sdk` builds the
   * `@vercel/sandbox` client from them. The base snapshot's id lives in Redis.
   */
  static readonly vercel = (
    sdk: (credentials: {
      readonly token: string;
      readonly teamId: string;
      readonly projectId: string;
    }) => SandboxSdk,
  ) =>
    Layer.effect(
      ScanRunnerPort,
      Effect.gen(function* () {
        const config = yield* SandboxConfig;
        const kv = yield* Kv;

        if (
          Option.isNone(config.token) ||
          Option.isNone(config.teamId) ||
          Option.isNone(config.projectId)
        ) {
          return unavailableRunner;
        }

        return createVercelRunner({
          sdk: sdk({
            token: Redacted.value(config.token.value),
            teamId: config.teamId.value,
            projectId: config.projectId.value,
          }),
          snapshots: {
            get: (name) => kv.get(`scan:base:${name}`),
            set: (name, snapshotId, ttlSeconds) =>
              kv.set(`scan:base:${name}`, snapshotId, ttlSeconds),
          },
          region: config.region,
          rebuild: Option.getOrUndefined(config.rebuild),
        });
      }),
    ).pipe(Layer.provide(Kv.layer));
}

/** The sandbox credentials and the base's region; all optional. */
const SandboxConfig = Config.all({
  token: Config.option(Config.Redacted("VERCEL_TOKEN")),
  teamId: Config.option(Config.NonEmptyString("VERCEL_TEAM_ID")),
  projectId: Config.option(Config.NonEmptyString("VERCEL_PROJECT_ID")),
  region: Config.String("SCAN_SANDBOX_REGION").pipe(Config.withDefault("iad1")),
  rebuild: Config.option(Config.NonEmptyString("SCAN_BASE_REBUILD")),
});

/** Scans that run at once across every API instance (BullMQ's global concurrency). */
const ScanConcurrency = Config.Int("SCAN_CONCURRENCY").pipe(Config.withDefault(4));

const log = (message: string, cause?: unknown) =>
  void Effect.runFork(Effect.logWarning(message, cause));

export class Scans extends Context.Service<Scans, ScansService>()("@comp/api/services/Scans") {
  static readonly layer = Layer.effect(
    Scans,
    Effect.gen(function* () {
      const { redisUrl } = yield* AppConfig;
      const concurrency = yield* ScanConcurrency;
      const db = yield* Database;
      const hub = yield* Hub;
      const runner = yield* ScanRunnerPort;
      const sessions = yield* ScanSessionPort;
      const url = Redacted.value(redisUrl);
      const recorder: HubRecorder = { record: hub.record, wake: hub.wake };

      const { queue, jobs } = yield* Effect.acquireRelease(
        Effect.sync(() => createScansQueue(url)),
        ({ queue: open }) => Effect.promise(() => open.close()),
      );

      const scans = makeScans({
        store: pgScanStore(db, recorder),
        runner,
        sessions,
        jobs,
        newId: () => createId(ID_PREFIXES.vendor_scan),
        now: Date.now,
        log,
        wake: hub.wake,
      });

      // Closing the worker lets running scans finish first.
      yield* Effect.acquireRelease(
        Effect.promise(() =>
          startScansWorker(
            url,
            queue,
            concurrency,
            {
              tick: async () => {
                await scans.tick();
              },
              scan: async (scanId) => {
                await scans.run(scanId);
              },
            },
            log,
          ),
        ),
        (worker) => Effect.promise(() => worker.close()),
      );

      yield* Effect.promise(() => upsertScansScheduler(queue));

      const enqueue = async (
        connectionId: string,
        trigger: ScanTrigger,
        startedBy: string | null = null,
      ) => {
        const started = await scans.start(connectionId, trigger, startedBy).catch((cause) => {
          // The scan check is paused in Workflows (ADR 0057).
          throw cause instanceof ScansPaused ? new ScansUnavailable(cause.message) : cause;
        });

        if (!started) throw new ScansUnavailable("This connection has no scan.");

        return started;
      };

      /** The scan's checks in a transaction; a refusal fails it with its typed error. */
      const check = (actor: Actor, connectionId: string) =>
        Effect.tryPromise({
          try: () =>
            db.transaction(async (tx) => {
              const caller = await callerIn(tx, actor);

              const connection = await tx.orm.public.Connection.where({
                workspaceId: caller.workspaceId,
                id: connectionId,
              }).first();

              // A personal connection is its member's alone, and none of them scans.
              if (!connection || connection.userId !== null) throw notFound("connection");

              if (connection.scanIntervalMinutes === null) {
                throw invalid("This connection has no scan.");
              }

              if (connection.status === "needs_reconnect") {
                throw invalid("Reconnect this connection before you scan it.");
              }

              if (connection.status === "paused") throw invalid("This connection is paused.");
            }),
          catch: (cause) => cause,
        }).pipe(
          Effect.catch((cause) =>
            cause instanceof Refusal ? Effect.fail(cause.error) : Effect.die(cause),
          ),
        );

      return Scans.of({
        enqueue,
        scanNow: (actor, connectionId) =>
          check(actor, connectionId).pipe(
            Effect.andThen(
              Effect.tryPromise({
                try: () => enqueue(connectionId, "manual", actor.userId),
                catch: (cause) => cause,
              }).pipe(
                Effect.catch((cause) =>
                  cause instanceof ScansUnavailable
                    ? Effect.fail(new Invalid({ message: cause.message }))
                    : Effect.die(cause),
                ),
              ),
            ),
            Effect.map((started) => ({
              scan_id: started.scanId,
              active: started.active,
              txid: started.txid,
            })),
          ),
      });
    }),
  ).pipe(Layer.provide([Database.layer, Hub.layer]));

  /**
   * The production scans: Prowler on Vercel Sandbox, with sessions that `Connections` opens from
   * the connection's sealed credential (spec 9.1.5).
   */
  static readonly live = Scans.layer.pipe(
    Layer.provide([ScanRunnerPort.vercel(vercelSandboxSdk), Connections.scanSessions]),
  );

  /** `ScanQueuePort` for `Connections`: a connect's first scan, and Scan now. */
  static readonly port = Layer.effect(
    ScanQueuePort,
    Effect.gen(function* () {
      const scans = yield* Scans;

      return ScanQueuePort.of({ enqueue: scans.enqueue });
    }),
  );
}
