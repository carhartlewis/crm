import { Context, Effect, Layer } from "effect";
import type { ScanRunnerError } from "./errors.ts";
import type { RawScanOutput } from "./findings.ts";
import type { ScanCredentials, ScanTarget } from "./scan-targets.ts";
import { vercelScanRunner } from "./vercel-runner-adapter.ts";

/**
 * `ScanRunner` (spec 9.1.5): where Prowler runs. Production is one Vercel Sandbox per scan
 * (`vercel-runner-adapter.ts`); tests provide a runner that returns stored Prowler output
 * (`fixture-runner.ts`). Without sandbox credentials the runner is `unavailableRunner`, and each
 * scan fails with `scanner_unavailable`.
 */

export interface ScanRun {
  readonly target: ScanTarget;
  /** Only for the sandbox command's environment: never on disk, in a log or in the job. */
  readonly credentials: ScanCredentials;
  /** When the scan must be done: the credentials' expiry less their reserve. */
  readonly deadline: Date;
  readonly signal?: AbortSignal;
}

export interface ScanRunner {
  readonly run: (scan: ScanRun) => Effect.Effect<RawScanOutput, ScanRunnerError>;
}

/** Where scans run: Vercel Sandbox, or nothing on a server without its credentials. */
export class ScanRunnerPort extends Context.Service<ScanRunnerPort, ScanRunner>()(
  "@comp/api/scans/ScanRunnerPort",
) {
  /**
   * Vercel Sandbox with `VERCEL_TOKEN`, `VERCEL_TEAM_ID` and `VERCEL_PROJECT_ID`; the base
   * snapshot's id lives in Redis. Requires `Kv`.
   */
  static readonly layer = Layer.effect(ScanRunnerPort, vercelScanRunner);
}

export { unavailableRunner } from "./vercel-runner-adapter.ts";
