import type {
  DesktopCaptureAnswer,
  DesktopCaptureJob,
  DesktopCaptureResult,
  DeviceCheckedIn,
} from "@comp/core/api";
import { Cause, Context, Effect, Layer } from "effect";
import { dieOnStoreError, type StoreError } from "../../../platform/failures.ts";
import { BrowserSignins } from "../../browser-signins/browser-signins.ts";
import { EvidenceCaptures } from "../captures/evidence-captures.ts";
import { DesktopJobNotFound } from "../errors.ts";
import { judgeObserved } from "../judge/page-judge.ts";
import { PageJudgePort } from "../judge/page-judge-port.ts";
import { observedOf } from "../runner/capture-outcome.ts";
import { CaptureRuns } from "../step/capture-runs.ts";
import { type DesktopJob, DesktopJobStore } from "./desktop-jobs-store.ts";

/**
 * Scheduled captures that run in a sign-in owner's desktop app (ADR 0058): for a site that binds
 * its session to the computer that signed in, so Comp AI's own runner can never use it. The
 * browser capture step writes one job per step run; the owner's next device check-in hands the
 * pending ones to the app; the app captures the page in the member's browser partition and posts
 * what it saw. The API asks the agent to judge the page, as for the runner (ADR 0061), stores
 * the capture and wakes the step, which adds the proof as it does for the runner.
 */

/** A device as the device token names it. */
export interface CheckedInDevice {
  readonly workspaceId: string;
  readonly personId: string;
}

export interface DesktopCapturesService {
  /** The pending jobs for a device's member, as the check-in answer carries them. */
  readonly jobsFor: (device: CheckedInDevice) => Effect.Effect<readonly DesktopCaptureJob[]>;
  /**
   * A device's check-in answer with its member's pending jobs, when there are any. A failed
   * lookup never fails the check-in: the answer goes without them, and the next one brings them.
   */
  readonly withJobs: (
    device: CheckedInDevice,
    answer: DeviceCheckedIn,
  ) => Effect.Effect<DeviceCheckedIn>;
  /**
   * Takes what the app saw for its member's job, asks the agent to judge it, stores the capture
   * or the failure, and wakes the step. A page that needs a sign-in, or one the agent could not
   * judge now, keeps the job queued (`retry`). A second answer for a finished job changes nothing
   * and answers the job's status; an answer that another one beat to the job is `failed`.
   */
  readonly complete: (
    device: CheckedInDevice,
    jobId: string,
    result: DesktopCaptureResult,
  ) => Effect.Effect<DesktopCaptureAnswer, DesktopJobNotFound>;
}

const bytesOf = (base64: string) => {
  try {
    return Uint8Array.fromBase64(base64);
  } catch {
    return null;
  }
};

/** The app's answer as the runner's script would have written it. */
const scriptResultOf = (result: DesktopCaptureResult) =>
  JSON.stringify(
    result.ok
      ? {
          ok: true,
          url: result.url,
          title: result.title,
          capturedAt: result.captured_at,
          viewport: {
            width: result.viewport.width,
            height: result.viewport.height,
            deviceScale: result.viewport.device_scale,
          },
          userAgent: result.user_agent,
          textSha256: result.text_sha256,
          // An app from before ADR 0061 sends no reading: the agent judges the address.
          reading: result.reading ?? { text: "", labels: "" },
        }
      : result,
  );

export class DesktopCaptures extends Context.Service<DesktopCaptures, DesktopCapturesService>()(
  "@comp/api/browser-evidence/DesktopCaptures",
) {
  /**
   * Needs `DesktopJobStore`, `PageJudgePort`, `EvidenceCaptures`, `BrowserSignins` and
   * `CaptureRuns`.
   */
  static readonly layer = Layer.effect(
    DesktopCaptures,
    Effect.gen(function* () {
      const jobs = yield* DesktopJobStore;
      const judge = yield* PageJudgePort;
      const captures = yield* EvidenceCaptures;
      const vault = yield* BrowserSignins;
      const runs = yield* CaptureRuns;

      const jobsFor = Effect.fn("DesktopCaptures.jobsFor")(function* (device: CheckedInDevice) {
        const userId = yield* jobs.memberOf(device.workspaceId, device.personId);

        if (!userId) return [];

        const pending = yield* jobs.pendingFor(device.workspaceId, userId);

        return pending.map(
          (job): DesktopCaptureJob => ({
            id: job.id,
            url: job.url,
            sites: job.sites,
            expect_text: job.expectText,
            account: job.account,
            full_page: job.fullPage,
            signin_id: job.signinId,
            signin_label: job.label,
          }),
        );
      }, dieOnStoreError);

      const withJobs = Effect.fn("DesktopCaptures.withJobs")(function* (
        device: CheckedInDevice,
        answer: DeviceCheckedIn,
      ) {
        const pending = yield* jobsFor(device).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning("desktop captures: jobs lookup failed", cause).pipe(
                  Effect.as([]),
                ),
          ),
        );

        return pending.length > 0 ? { ...answer, capture_jobs: pending } : answer;
      });

      const complete = Effect.fn("DesktopCaptures.complete")(function* (
        device: CheckedInDevice,
        jobId: string,
        result: DesktopCaptureResult,
      ): Effect.fn.Return<DesktopCaptureAnswer, DesktopJobNotFound | StoreError> {
        const userId = yield* jobs.memberOf(device.workspaceId, device.personId);
        const job = yield* jobs.get(device.workspaceId, jobId);

        if (!job || !userId || job.ownerUserId !== userId)
          return yield* new DesktopJobNotFound({ message: "No capture job with that id." });

        if (job.status !== "pending") return { status: job.status };

        const sites = yield* jobs.sitesOf(job.signinId);

        const observed = observedOf(
          { sites, fullPage: job.fullPage },
          scriptResultOf(result),
          result.ok ? bytesOf(result.png) : null,
          null,
        );

        const outcome = observed.ok
          ? yield* judgeObserved(
              judge,
              {
                sites,
                account: job.account ?? undefined,
                expectText: job.expectText ?? undefined,
                purpose: (yield* jobs.purposeOf(job.runId, job.nodeKey)) ?? undefined,
              },
              observed.page,
              observed.ready,
            )
          : observed;

        // Signed out on that computer: the sign-in is lost, and the job stays queued, so the app
        // runs it again, at once when the person signs in.
        if (!outcome.ok && outcome.failure === "signin_lost") {
          yield* vault.markLost(job.workspaceId, job.signinId);

          return { status: "retry", reason: "signin" };
        }

        // Not judged now: the job stays queued and the app tries again later.
        if (!outcome.ok && outcome.failure === "judge_unavailable")
          return { status: "retry", reason: "judge" };

        let finished: Pick<DesktopJob, "failure" | "error" | "captureId"> & {
          readonly status: "done" | "failed";
        };

        if (outcome.ok) {
          // The agent judged the page good, so a refusal here is a bug: a defect, not an answer.
          const created = yield* captures
            .create({
              workspaceId: job.workspaceId,
              evidenceId: null,
              actor: {
                kind: "workflow",
                userId: job.ownerUserId,
                originId: job.runId,
                step: job.nodeKey,
              },
              png: outcome.png,
              facts: outcome.facts,
            })
            .pipe(Effect.orDie);

          finished = { status: "done", failure: null, error: null, captureId: created.id };
        } else {
          finished = {
            status: "failed",
            failure: outcome.failure === "recipe_stale" ? "recipe_stale" : "page_failed",
            error: outcome.message,
            captureId: null,
          };
        }

        // Another answer finished the job first: this one was not kept.
        if (!(yield* jobs.finish(job.id, finished))) return { status: "failed" };

        // A capture that worked shows the sign-in works again.
        if (finished.status === "done") yield* vault.markWorking(job.workspaceId, job.signinId);

        yield* runs.resumeStep(job.runId, job.nodeKey);

        return { status: finished.status };
      }, dieOnStoreError);

      return DesktopCaptures.of({ jobsFor, withJobs, complete });
    }),
  );
}
