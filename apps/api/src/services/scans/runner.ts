import type { ScanErrorCode } from "@comp/core/compliance";
import type { RawScanOutput } from "./findings.ts";
import type { AwsScanCredentials, ScanTarget } from "./prowler.ts";

/**
 * `ScanRunner` (spec 9.1.5): where Prowler runs. Production is one Vercel Sandbox per scan
 * (`vercel-runner.ts`); tests inject a runner that returns stored Prowler output
 * (`fixture-runner.ts`). Without sandbox credentials the runner is `unavailableRunner`, and each
 * scan fails with `scanner_unavailable`.
 */

export interface ScanRun {
  readonly target: ScanTarget;
  /** Only for the sandbox command's environment: never on disk, in a log or in the job. */
  readonly credentials: AwsScanCredentials;
  /** When the scan must be done: the credentials' expiry less their reserve. */
  readonly deadline: Date;
  readonly signal?: AbortSignal;
}

export interface ScanRunner {
  readonly run: (scan: ScanRun) => Promise<RawScanOutput>;
}

/** Why a run failed, as the scan's fixed error code. The message never holds a secret. */
export class ScanRunnerError extends Error {
  override readonly name = "ScanRunnerError";

  constructor(
    readonly code: Extract<
      ScanErrorCode,
      "scanner_unavailable" | "timeout" | "output_invalid" | "internal"
    >,
    message: string,
  ) {
    super(message);
  }
}

/** The runner of a server without sandbox credentials. */
export const unavailableRunner: ScanRunner = {
  run: async () => {
    throw new ScanRunnerError(
      "scanner_unavailable",
      "Scans are not set up on this server: it has no sandbox credentials.",
    );
  },
};
