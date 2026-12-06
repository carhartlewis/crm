import type { ScanErrorCode } from "@comp/core/compliance";
import { DateTime, Effect } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { ScanOutputInvalid, ScanRunnerError } from "./errors.ts";
import { parseScanOutput } from "./findings.ts";
import { scanScope } from "./import.ts";
import type { ScanRunner } from "./runner.ts";
import { errorText, type ScanStoreService } from "./scan-store.ts";
import type { ScanTarget } from "./scan-targets.ts";
import type { ScanSessions } from "./sessions.ts";

/**
 * One `scan` job (spec 9.1.5):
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

export type ScanOutcome = "done" | "skipped" | "failed" | "needs_reconnect";

export interface ScanJobDeps {
  readonly store: ScanStoreService;
  readonly runner: ScanRunner;
  readonly sessions: ScanSessions;
}

const later = (ms: number) =>
  DateTime.nowAsDate.pipe(Effect.map((now) => new Date(now.getTime() + ms)));

/** The scan `failed` with a fixed code; the next scan comes one interval from now. */
export const failScan = Effect.fnUntraced(function* (
  store: ScanStoreService,
  scanId: string,
  code: ScanErrorCode,
  error: string,
) {
  yield* store.fail(scanId, code, errorText(error), yield* DateTime.nowAsDate);
  yield* Effect.logWarning(`scans: scan ${scanId} failed (${code})`);
});

/** A runner's failure fails the scan with its code; an unexpected cause goes to the log. */
const runnerFailed = Effect.fnUntraced(function* (
  store: ScanStoreService,
  scanId: string,
  error: ScanRunnerError,
) {
  // The message can carry provider text; it never carries the credentials.
  yield* failScan(store, scanId, error.code, error.message);

  if (error.cause !== undefined) {
    yield* Effect.logWarning(`scans: scan ${scanId} stopped`, error.cause);
  }
});

/** Prowler's output, read; a runner error or unreadable output fails the scan with its code. */
const scanOutput = Effect.fnUntraced(function* (
  deps: ScanJobDeps,
  scanId: string,
  scan: Parameters<ScanRunner["run"]>[0],
) {
  return yield* deps.runner.run(scan).pipe(
    Effect.flatMap((output) =>
      Effect.try({
        try: () => parseScanOutput(output),
        catch: (cause) =>
          cause instanceof ScanOutputInvalid
            ? cause
            : new ScanRunnerError({
                code: "internal",
                message: "The scan stopped unexpectedly.",
                cause,
              }),
      }),
    ),
    // A runner that threw is the scan's `internal` failure, never a crashed job.
    Effect.catchDefect((cause) =>
      Effect.fail(
        new ScanRunnerError({ code: "internal", message: "The scan stopped unexpectedly.", cause }),
      ),
    ),
    Effect.map((result) => ({ ok: true as const, result })),
    Effect.catchTags({
      ScanRunnerError: (error) =>
        runnerFailed(deps.store, scanId, error).pipe(Effect.as({ ok: false as const })),
      ScanOutputInvalid: (error) =>
        failScan(deps.store, scanId, "output_invalid", error.message).pipe(
          Effect.as({ ok: false as const }),
        ),
    }),
  );
});

export const runScanJob = Effect.fnUntraced(function* (
  deps: ScanJobDeps,
  scanId: string,
): Effect.fn.Return<ScanOutcome, StoreError> {
  const { store } = deps;
  const now = yield* DateTime.nowAsDate;
  const claimed = yield* store.claim(scanId, now, new Date(now.getTime() + RUN_LEASE_MS));

  if (!claimed) return "skipped";

  if (!claimed.connection) {
    yield* failScan(store, scanId, "internal", "The connection was removed.");

    return "failed";
  }

  const { connection } = claimed;

  const session = yield* deps.sessions.open(connection.id).pipe(
    Effect.map((opened) => ({ answered: true as const, opened })),
    Effect.catchTag("ScanSessionUnavailable", (error) =>
      failScan(store, scanId, "internal", `The provider did not answer: ${error.message}`).pipe(
        Effect.as({ answered: false as const }),
      ),
    ),
  );

  if (!session.answered) return "failed";

  const opened = session.opened;

  if (!opened.ok) {
    if (opened.reason === "credentials") {
      yield* store.connectionLost({
        scanId,
        connectionId: connection.id,
        code: opened.code,
        error: errorText(opened.message),
        now: yield* DateTime.nowAsDate,
      });

      return "needs_reconnect";
    }

    yield* failScan(store, scanId, "internal", opened.message);

    return "failed";
  }

  const target: ScanTarget =
    opened.target.provider === "aws" && opened.target.regions.length === 0
      ? { ...opened.target, regions: AWS_DEFAULT_REGIONS }
      : opened.target;

  const output = yield* scanOutput(deps, scanId, {
    target,
    credentials: opened.credentials,
    deadline: new Date(opened.expiresAt.getTime() - CREDENTIAL_RESERVE_MS),
  });

  if (!output.ok) return "failed";

  const { result } = output;

  return yield* Effect.gen(function* () {
    yield* store.importing(scanId, yield* later(IMPORT_LEASE_MS));
    yield* store.complete({
      scanId,
      result,
      provider: target.provider,
      scope: scanScope(target, connection.accountKey, result.accounts),
      now: yield* DateTime.nowAsDate,
    });

    return "done" as const;
  }).pipe(
    Effect.catchTag("StoreError", (error) =>
      Effect.gen(function* () {
        yield* Effect.logWarning(`scans: import of ${scanId} failed`, error.cause);
        yield* failScan(store, scanId, "import_failed", "The scan's result could not be saved.");

        return "failed" as const;
      }),
    ),
  );
});
