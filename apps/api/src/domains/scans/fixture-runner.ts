import { Effect } from "effect";
import { ScanRunnerError } from "./errors.ts";
import type { RawScanOutput } from "./findings.ts";
import type { ScanRunner } from "./runner.ts";
import type { ScanTarget } from "./scan-targets.ts";

/**
 * A `ScanRunner` for tests and dev that returns stored Prowler output instead of starting a
 * sandbox (spec 14). Each run takes the next output: a `ScanRunnerError` fails the run with its
 * code, any other error is a defect (the scan's `internal` failure), and a run with none left
 * fails the same way. It records the targets it ran, never the credentials.
 */

/** One failed check in the converter's line format. */
export interface FixtureFinding {
  readonly checkId: string;
  readonly severity?: string;
  readonly title?: string;
  readonly service?: string;
  readonly accountId?: string;
  readonly region?: string;
  readonly resourceUid: string;
  readonly resourceType?: string;
}

/** One explicit PASS: check, account, region and resource. */
export interface FixturePass {
  readonly checkId: string;
  readonly accountId?: string;
  readonly region?: string;
  readonly resourceId: string;
}

export const FIXTURE_ACCOUNT = "123456789012";

/** Stored output as the sandbox converter writes it. `full` writes the coverage file. */
export function fixtureOutput(input: {
  readonly findings?: readonly FixtureFinding[];
  readonly passes?: readonly FixturePass[];
  readonly full?: boolean;
  readonly exitCode?: number;
}): RawScanOutput {
  const findings = input.findings ?? [];
  const passes = input.passes ?? [];

  return {
    exitCode: input.exitCode ?? 0,
    coverageComplete: input.full ?? true,
    findings: findings
      .map((finding) =>
        JSON.stringify({
          check_id: finding.checkId,
          service: finding.service ?? finding.checkId.split("_")[0] ?? "",
          severity: finding.severity ?? "high",
          title: finding.title ?? finding.checkId.replaceAll("_", " "),
          status_detail: "",
          description: "",
          risk: "",
          remediation: "",
          references: [],
          account_id: finding.accountId ?? FIXTURE_ACCOUNT,
          region: finding.region ?? "us-east-1",
          resource_uid: finding.resourceUid,
          resource_name: "",
          resource_type: finding.resourceType ?? "",
        }),
      )
      .join("\n"),
    passes: passes
      .map((pass) =>
        JSON.stringify([
          pass.checkId,
          pass.accountId ?? FIXTURE_ACCOUNT,
          pass.region ?? "us-east-1",
          pass.resourceId,
        ]),
      )
      .join("\n"),
    summary: JSON.stringify({
      failed: findings.length,
      passed: passes.length,
      truncated: false,
      passesTruncated: false,
      readable: true,
    }),
  };
}

/** A target as the fixture runner records it; only an AWS target has an account id. */
export type RecordedTarget = ScanTarget & { readonly accountId?: string };

export interface FixtureRunner extends ScanRunner {
  /** The targets of every run, in order. */
  readonly runs: RecordedTarget[];
  /** Queues the output of the next run, or the error it fails with. */
  readonly push: (output: RawScanOutput | Error) => void;
}

export function createFixtureRunner(
  outputs: readonly (RawScanOutput | Error)[] = [],
): FixtureRunner {
  const queue = [...outputs];
  const runs: RecordedTarget[] = [];

  return {
    runs,
    push: (output) => {
      queue.push(output);
    },
    run: (scan) =>
      Effect.suspend(() => {
        runs.push(scan.target);

        const next = queue.shift();

        if (!next) return Effect.die(new Error("No stored scan output is left."));

        if (next instanceof ScanRunnerError) return Effect.fail(next);

        return next instanceof Error ? Effect.die(next) : Effect.succeed(next);
      }),
  };
}
