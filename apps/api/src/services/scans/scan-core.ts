import type { ScanTrigger } from "@comp/core/compliance";
import { parseScanOutput, ScanOutputInvalid } from "./findings.ts";
import { scanScope } from "./import.ts";
import { type ScanRunner, ScanRunnerError } from "./runner.ts";
import { SCANS_PAUSED_MESSAGE } from "./scan-runs.ts";
import { errorText, type ScanStore, type StartedScan } from "./scan-store.ts";
import type { ScanTarget } from "./scan-targets.ts";
import type { ScanSessions } from "./sessions.ts";

/**
 * The scans (spec 9.1.5) without BullMQ or Effect: `start` queues a scan, `tick` starts the scans
 * that are due and fails the ones whose lease ended, and `run` is one `scan` job:
 *
 * 1. claim the scan (`running`, with a lease);
 * 2. short-lived credentials from `Connections.scanSession`;
 * 3. Prowler through the `ScanRunner`, the credentials only in the sandbox command's environment;
 * 4. `importing`, then the import in one transaction, with `vendor_scan.completed`;
 * 5. a credential failure sets the connection to `needs_reconnect`; any other failure fails the
 *    scan with a fixed code. Every failed scan moves the next scan one interval on.
 */

const MINUTE_MS = 60_000;

/** The running lease: the sandbox's 60 minutes, with room to read its output. */
export const RUN_LEASE_MS = 75 * MINUTE_MS;

/** The importing lease. */
export const IMPORT_LEASE_MS = 15 * MINUTE_MS;

/** Credentials keep this much in reserve: the scan must end before it. */
export const CREDENTIAL_RESERVE_MS = 5 * MINUTE_MS;

/** A scan still queued this long lost its job; the tick queues it again. */
export const STALE_QUEUED_MS = 10 * MINUTE_MS;

/** Connections the tick reads per page, and at most this many pages per tick. */
export const TICK_PAGE = 50;
const TICK_PAGES = 20;

/**
 * The AWS regions a scan covers when the session names none: the regions every account has
 * enabled. Opt-in regions join when a connection names them.
 */
export const AWS_DEFAULT_REGIONS = [
  "ap-northeast-1",
  "ap-northeast-2",
  "ap-northeast-3",
  "ap-south-1",
  "ap-southeast-1",
  "ap-southeast-2",
  "ca-central-1",
  "eu-central-1",
  "eu-north-1",
  "eu-west-1",
  "eu-west-2",
  "eu-west-3",
  "sa-east-1",
  "us-east-1",
  "us-east-2",
  "us-west-1",
  "us-west-2",
] as const;

export interface ScanJobs {
  /** Adds the `scan` job of a scan (job id `scan.<scanId>`). */
  readonly scan: (scanId: string) => Promise<void>;
}

export interface ScansDeps {
  readonly store: ScanStore;
  readonly runner: ScanRunner;
  readonly sessions: ScanSessions;
  readonly jobs: ScanJobs;
  readonly newId: () => string;
  readonly now: () => number;
  readonly log: (message: string, cause?: unknown) => void;
  /** After a write that recorded events: the hub's dispatch. */
  readonly wake: () => void;
}

export type ScanOutcome = "done" | "skipped" | "failed" | "needs_reconnect";

/** The workspace's scan check is paused in Workflows (ADR 0057): no scan starts. */
export class ScansPaused extends Error {
  override readonly name = "ScansPaused";
}

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export function makeScans(deps: ScansDeps) {
  const { store } = deps;
  const at = () => new Date(deps.now());

  /**
   * Queues a scan, or returns the active one; its job is added after the commit. Throws
   * `ScansPaused` while the workspace's scan check is paused (ADR 0057).
   */
  async function start(
    connectionId: string,
    trigger: ScanTrigger,
    startedBy: string | null = null,
  ): Promise<StartedScan | null> {
    const started = await store.start({
      id: deps.newId(),
      connectionId,
      trigger,
      now: at(),
      startedBy,
    });

    if (started === "paused") throw new ScansPaused(SCANS_PAUSED_MESSAGE);

    if (started && !started.active) await deps.jobs.scan(started.scanId);

    return started;
  }

  async function fail(scanId: string, code: Parameters<ScanStore["fail"]>[1], error: string) {
    await store.fail(scanId, code, errorText(error), at());
    deps.log(`scans: scan ${scanId} failed (${code})`);
  }

  async function run(scanId: string): Promise<ScanOutcome> {
    const now = at();
    const claimed = await store.claim(scanId, now, new Date(now.getTime() + RUN_LEASE_MS));

    if (!claimed) return "skipped";

    if (!claimed.connection) {
      await fail(scanId, "internal", "The connection was removed.");

      return "failed";
    }

    const connectionId = claimed.connection.id;
    let session: Awaited<ReturnType<ScanSessions["open"]>>;

    try {
      session = await deps.sessions.open(connectionId);
    } catch (cause) {
      await fail(scanId, "internal", `The provider did not answer: ${messageOf(cause)}`);

      return "failed";
    }

    if (!session.ok) {
      if (session.reason === "credentials") {
        await store.connectionLost({
          scanId,
          connectionId,
          code: session.code,
          error: errorText(session.message),
          now: at(),
        });
        deps.wake();

        return "needs_reconnect";
      }

      await fail(scanId, "internal", session.message);

      return "failed";
    }

    const target: ScanTarget =
      session.target.provider === "aws" && session.target.regions.length === 0
        ? { ...session.target, regions: AWS_DEFAULT_REGIONS }
        : session.target;

    let result: ReturnType<typeof parseScanOutput>;

    try {
      const output = await deps.runner.run({
        target,
        credentials: session.credentials,
        deadline: new Date(session.expiresAt.getTime() - CREDENTIAL_RESERVE_MS),
      });

      result = parseScanOutput(output);
    } catch (cause) {
      if (cause instanceof ScanRunnerError) {
        await fail(scanId, cause.code, cause.message);
      } else if (cause instanceof ScanOutputInvalid) {
        await fail(scanId, "output_invalid", cause.message);
      } else {
        // The message can carry provider text; it never carries the credentials.
        await fail(scanId, "internal", "The scan stopped unexpectedly.");
        deps.log(`scans: scan ${scanId} stopped`, cause);
      }

      return "failed";
    }

    try {
      await store.importing(scanId, new Date(deps.now() + IMPORT_LEASE_MS));
      await store.complete({
        scanId,
        result,
        provider: target.provider,
        scope: scanScope(target, claimed.connection.accountKey, result.accounts),
        now: at(),
      });
      deps.wake();

      return "done";
    } catch (cause) {
      deps.log(`scans: import of ${scanId} failed`, cause);
      await fail(scanId, "import_failed", "The scan's result could not be saved.");

      return "failed";
    }
  }

  /**
   * The 5-minute tick: fails scans whose lease ended, queues again the scans whose job was lost,
   * and starts a scheduled scan for each due connection, 50 per page.
   */
  async function tick() {
    const now = at();

    await store.expireLeases(now);

    for (const scanId of await store.staleQueued(new Date(now.getTime() - STALE_QUEUED_MS))) {
      // oxlint-disable-next-line no-await-in-loop -- a few jobs, one after another.
      await deps.jobs.scan(scanId);
    }

    let started = 0;

    for (let page = 0; page < TICK_PAGES; page += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each page moves the due times it read.
      const due = await store.dueConnections(at(), TICK_PAGE);

      for (const connectionId of due) {
        try {
          // oxlint-disable-next-line no-await-in-loop -- one connection after another.
          if (await start(connectionId, "schedule")) started += 1;
        } catch (cause) {
          // Paused since the page was read: the connection stays due until the resume.
          if (!(cause instanceof ScansPaused)) throw cause;
        }
      }

      if (due.length < TICK_PAGE) break;
    }

    return started;
  }

  return { start, run, tick };
}

export type ScansCore = ReturnType<typeof makeScans>;
