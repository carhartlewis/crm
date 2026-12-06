import { Config, Context, Effect, Layer, Option, Redacted } from "effect";
import { Kv } from "../../../platform/kv.ts";
import type { CaptureRunner } from "../contracts.ts";
import { PageJudgePort } from "../judge/page-judge-port.ts";
import { createSandboxCaptureRunner, unavailableCaptureRunner } from "./browser-runner.ts";
import { kvSnapshots, vercelRunnerSdk } from "./sandbox-adapter.ts";

/**
 * The browser runner as an Effect service (ADR 0058). With the team's sandbox credentials (the
 * same ones scans use) it runs captures in Vercel Sandbox; without them every run fails with
 * `runner_unavailable`. Tests provide `CaptureRunnerPort.of(createFixtureCaptureRunner(...))`.
 */

const RunnerConfig = Config.all({
  token: Config.option(Config.Redacted("VERCEL_TOKEN")),
  teamId: Config.option(Config.NonEmptyString("VERCEL_TEAM_ID")),
  projectId: Config.option(Config.NonEmptyString("VERCEL_PROJECT_ID")),
  region: Config.String("SCAN_SANDBOX_REGION").pipe(Config.withDefault("iad1")),
});

export class CaptureRunnerPort extends Context.Service<CaptureRunnerPort, CaptureRunner>()(
  "@comp/api/browser-evidence/CaptureRunnerPort",
) {
  /** Needs `Kv` for the base snapshot's id, and `PageJudgePort` to judge each page (ADR 0061). */
  static readonly layer = Layer.effect(
    CaptureRunnerPort,
    Effect.gen(function* () {
      const config = yield* RunnerConfig;
      const kv = yield* Kv;
      const judge = yield* PageJudgePort;

      if (
        Option.isNone(config.token) ||
        Option.isNone(config.teamId) ||
        Option.isNone(config.projectId)
      )
        return unavailableCaptureRunner;

      return createSandboxCaptureRunner({
        judge,
        sdk: vercelRunnerSdk({
          token: Redacted.value(config.token.value),
          teamId: config.teamId.value,
          projectId: config.projectId.value,
        }),
        snapshots: kvSnapshots(kv),
        region: config.region,
      });
    }),
  );
}
