import { Context, Effect, Layer } from "effect";
import { BrowserSignins } from "../browser-signins.ts";
import { EvidenceCaptures } from "../evidence-captures.ts";
import { Postgres } from "../Postgres.ts";
import { CaptureRuns } from "./capture-runs.ts";
import { PageJudgePort } from "./page-judge-live.ts";
import {
  type DesktopCaptures as DesktopCaptureJobs,
  makeDesktopCaptures,
  pgDesktopJobs,
} from "./desktop-jobs.ts";

/**
 * Desktop capture jobs as an Effect service (ADR 0058): the device check-in hands a member's
 * pending jobs to their desktop app, and the app's answer comes back through `complete`.
 */
export class DesktopCaptures extends Context.Service<DesktopCaptures, DesktopCaptureJobs>()(
  "@comp/api/services/DesktopCaptures",
) {
  static readonly layer = Layer.effect(
    DesktopCaptures,
    Effect.gen(function* () {
      const pool = yield* Postgres;

      return makeDesktopCaptures({
        jobs: pgDesktopJobs(pool),
        judge: yield* PageJudgePort,
        captures: yield* EvidenceCaptures,
        vault: yield* BrowserSignins,
        runs: yield* CaptureRuns,
      });
    }),
  ).pipe(
    Layer.provide([
      Postgres.layer,
      EvidenceCaptures.layer,
      BrowserSignins.layer,
      CaptureRuns.layer,
      PageJudgePort.layer,
    ]),
  );
}
