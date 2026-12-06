import { Invalid, NotFound } from "@comp/core/api";
import type { ScanTrigger } from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Context, DateTime, Effect, Layer } from "effect";
import { dieOnStoreError, type StoreError } from "../../platform/failures.ts";
import type { ComplianceError } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import { SCANS_PAUSED_MESSAGE, ScansPaused, ScansUnavailable } from "./errors.ts";
import { ScanRunnerPort } from "./runner.ts";
import { ScanJobs } from "./scan-jobs.ts";
import { type ScanOutcome, runScanJob } from "./scan-job.ts";
import { ScanStore, type StartedScan } from "./scan-store.ts";
import { ScanSessionPort } from "./sessions.ts";

/**
 * The scans as an Effect service (spec 9.1.5). Its layer starts the `scans` worker in its scope,
 * whether or not `AGENT_PROXY_SECRET` is set. Without sandbox credentials the runner is
 * `unavailableRunner`: each scan fails with `scanner_unavailable`, and the vendor sheet shows it.
 */

const MINUTE_MS = 60_000;

/** A scan still queued this long lost its job; the tick queues it again. */
export const STALE_QUEUED_MS = 10 * MINUTE_MS;

/** Connections the tick reads per page, and at most this many pages per tick. */
export const TICK_PAGE = 50;
const TICK_PAGES = 20;

export interface ScansService {
  /**
   * Queues a scan, or returns the active one; its job is added after the commit. Null when the
   * connection cannot scan; `ScansPaused` while the workspace's scan check is paused (ADR 0057).
   */
  readonly start: (
    connectionId: string,
    trigger: ScanTrigger,
    startedBy?: string | null,
  ) => Effect.Effect<StartedScan | null, ScansPaused>;
  /** Queues a scan of a connection, or returns its active scan (`ScanQueuePort`). */
  readonly enqueue: (
    connectionId: string,
    trigger: ScanTrigger,
    startedBy?: string | null,
  ) => Effect.Effect<StartedScan, ScansUnavailable>;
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
  /** One `scan` job. */
  readonly run: (scanId: string) => Effect.Effect<ScanOutcome>;
  /**
   * The 5-minute tick: fails scans whose lease ended, queues again the scans whose job was lost,
   * and starts a scheduled scan for each due connection, 50 per page. Answers how many started.
   */
  readonly tick: () => Effect.Effect<number>;
}

export class Scans extends Context.Service<Scans, ScansService>()("@comp/api/scans/Scans") {
  /** Requires `ScanStore`, `ScanRunnerPort`, `ScanSessionPort` and `ScanJobs`. */
  static readonly layer = Layer.effect(
    Scans,
    Effect.gen(function* () {
      const store = yield* ScanStore;
      const runner = yield* ScanRunnerPort;
      const sessions = yield* ScanSessionPort;
      const jobs = yield* ScanJobs;

      const queue = Effect.fnUntraced(function* (
        connectionId: string,
        trigger: ScanTrigger,
        startedBy: string | null,
      ) {
        const started = yield* store.start({
          id: createId(ID_PREFIXES.vendor_scan),
          connectionId,
          trigger,
          now: yield* DateTime.nowAsDate,
          startedBy,
        });

        if (started === "paused") return yield* new ScansPaused({ message: SCANS_PAUSED_MESSAGE });

        if (started && !started.active) yield* jobs.scan(started.scanId);

        return started;
      });

      const start = Effect.fn("Scans.start")(function* (
        connectionId: string,
        trigger: ScanTrigger,
        startedBy: string | null = null,
      ) {
        return yield* queue(connectionId, trigger, startedBy);
      }, dieOnStoreError);

      const enqueue = Effect.fn("Scans.enqueue")(function* (
        connectionId: string,
        trigger: ScanTrigger,
        startedBy: string | null = null,
      ) {
        const started = yield* queue(connectionId, trigger, startedBy).pipe(
          // The scan check is paused in Workflows (ADR 0057).
          Effect.catchTag("ScansPaused", (paused) =>
            Effect.fail(new ScansUnavailable({ message: paused.message })),
          ),
        );

        if (!started)
          return yield* new ScansUnavailable({ message: "This connection has no scan." });

        return started;
      }, dieOnStoreError);

      const scanNow = Effect.fn("Scans.scanNow")(function* (actor: Actor, connectionId: string) {
        const connection = yield* store.scanNowConnection(actor, connectionId);

        // A personal connection is its member's alone, and none of them scans.
        if (!connection || connection.userId !== null) {
          return yield* new NotFound({ message: "No connection with that id in this workspace." });
        }

        if (connection.scanIntervalMinutes === null) {
          return yield* new Invalid({ message: "This connection has no scan." });
        }

        if (connection.status === "needs_reconnect") {
          return yield* new Invalid({ message: "Reconnect this connection before you scan it." });
        }

        if (connection.status === "paused") {
          return yield* new Invalid({ message: "This connection is paused." });
        }

        const started = yield* enqueue(connectionId, "manual", actor.userId).pipe(
          Effect.mapError((error) => new Invalid({ message: error.message })),
        );

        return { scan_id: started.scanId, active: started.active, txid: started.txid };
      }, dieOnStoreError);

      const run = Effect.fn("Scans.run")(function* (
        scanId: string,
      ): Effect.fn.Return<ScanOutcome, StoreError> {
        return yield* runScanJob({ store, runner, sessions }, scanId);
      }, dieOnStoreError);

      const tick = Effect.fn("Scans.tick")(function* () {
        const now = yield* DateTime.nowAsDate;

        yield* store.expireLeases(now);

        for (const scanId of yield* store.staleQueued(new Date(now.getTime() - STALE_QUEUED_MS))) {
          yield* jobs.scan(scanId);
        }

        let started = 0;

        for (let page = 0; page < TICK_PAGES; page += 1) {
          // Each page moves the due times it read.
          const due = yield* store.dueConnections(yield* DateTime.nowAsDate, TICK_PAGE);

          for (const connectionId of due) {
            const scan = yield* queue(connectionId, "schedule", null).pipe(
              // Paused since the page was read: the connection stays due until the resume.
              Effect.catchTag("ScansPaused", () => Effect.succeed(null)),
            );

            if (scan) started += 1;
          }

          if (due.length < TICK_PAGE) break;
        }

        return started;
      }, dieOnStoreError);

      yield* jobs.work({
        tick: tick().pipe(Effect.asVoid),
        scan: (scanId) => run(scanId).pipe(Effect.asVoid),
      });

      return Scans.of({ start, enqueue, scanNow, run, tick });
    }),
  );
}
