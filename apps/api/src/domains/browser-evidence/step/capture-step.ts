import { hostInSites } from "@comp/core/evidence-capture";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Cause, Clock, Context, Effect, Exit, Layer, Option } from "effect";
import { dieOnStoreError } from "../../../platform/failures.ts";
import { BrowserSignins } from "../../browser-signins/browser-signins.ts";
import { Evidence } from "../../evidence/evidence.ts";
import type {
  BrowserCaptureRequest,
  BrowserCaptureResult,
  BrowserCaptureStep,
} from "../../workflows/engine/browser-capture.ts";
import { EvidenceCaptures } from "../captures/evidence-captures.ts";
import { DesktopJobStore } from "../desktop/desktop-jobs-store.ts";
import { CaptureRunnerPort } from "../runner/capture-runner-port.ts";
import { SigninNotifier } from "./signin-notifier.ts";

/**
 * A browser capture step (ADR 0058, spec 6): open the saved sign-in, run the browser runner,
 * which asks the agent what the page shows (ADR 0061), store the capture and attach it as proof,
 * all as the member the run acts for. A lost sign-in is marked once (`browser_signin.lost`, which opens the owner's task) and the step waits until the
 * sign-in is saved again. No model runs.
 *
 * A sign-in whose captures run in its owner's desktop app (`runner: desktop`) gets a desktop job
 * instead, and the step waits for the app's answer. A fresh sign-in that the runner finds lost on
 * its first run belongs to a site that binds its session to the computer that signed in: it moves
 * to the desktop app at once, instead of asking for a sign-in that would fail the same way.
 */

/** How long a step that waits for a sign-in waits before it looks again by itself. */
export const SIGNIN_RECHECK_MS = 24 * 3_600_000;

/** How long a step waits when the agent could not judge its page (ADR 0061). */
export const JUDGE_RECHECK_MS = 15 * 60_000;

/**
 * How long a run waits for someone to sign in before its step fails (ADR 0061). It is reminded
 * at each daily look until then; the next scheduled run, or Run now, tries again.
 */
export const SIGNIN_WAIT_MAX_MS = 7 * 24 * 3_600_000;

const time = (iso: string) => iso.slice(11, 19);

const failed = (error: string): BrowserCaptureResult => ({ kind: "failed", error });

/** The message of an exit's typed failure, or `fallback` for a defect. */
const failureMessage = <A, E extends { readonly message: string }>(
  exit: Exit.Exit<A, E>,
  fallback: string,
) =>
  Option.match(Exit.findErrorOption(exit), {
    onNone: () => fallback,
    onSome: (error) => error.message,
  });

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
};

export interface CaptureStepService {
  /** Runs one step; every failure is a `failed` result. */
  readonly run: BrowserCaptureStep;
}

export class CaptureStep extends Context.Service<CaptureStep, CaptureStepService>()(
  "@comp/api/browser-evidence/CaptureStep",
) {
  /**
   * Needs `BrowserSignins`, `CaptureRunnerPort`, `EvidenceCaptures`, `Evidence` and
   * `SigninNotifier`. With a `DesktopJobStore` in the context, sign-ins that run on their
   * owner's desktop get jobs; without one, such steps fail.
   */
  static readonly layer = Layer.effect(
    CaptureStep,
    Effect.gen(function* () {
      const vault = yield* BrowserSignins;
      const runner = yield* CaptureRunnerPort;
      const captures = yield* EvidenceCaptures;
      const evidence = yield* Evidence;
      const notifier = yield* SigninNotifier;
      const desktop = Option.getOrNull(yield* Effect.serviceOption(DesktopJobStore));

      const run = Effect.fn("CaptureStep.run")(function* ({
        workspaceId,
        runId,
        nodeKey,
        actsAs,
        runStartedAt,
        config,
      }: BrowserCaptureRequest) {
        if (!actsAs) return failed("This run acts for nobody, so it cannot add proof.");

        const signin = yield* vault.open(workspaceId, config.signinId);

        if (!signin)
          return failed(
            "The browser sign-in this step uses was removed. Save a new one and update the step.",
          );

        if (signin.status === "paused")
          return failed(
            `The browser sign-in "${signin.label}" is paused because its owner left the workspace.`,
          );

        const waiting = Effect.fnUntraced(function* (
          log: string,
          reason: "needs_login" | "desktop" | "judge" = "needs_login",
          recheckMs = SIGNIN_RECHECK_MS,
        ) {
          const result: BrowserCaptureResult = {
            kind: "needs_login",
            signinId: signin.id,
            reason,
            recheckAt: (yield* Clock.currentTimeMillis) + recheckMs,
            log,
          };

          return result;
        });

        /**
         * A lost sign-in that nobody restored for `SIGNIN_WAIT_MAX_MS` fails the step, with one
         * last message to its owner; before that, each look reminds them.
         */
        const stillLost = Effect.fnUntraced(function* (log: string, jobId?: string) {
          if ((yield* Clock.currentTimeMillis) - runStartedAt >= SIGNIN_WAIT_MAX_MS) {
            // The desktop app stops trying this step's page too.
            if (jobId && desktop)
              yield* desktop.finish(jobId, {
                status: "failed",
                failure: "signin_lost",
                error: "Nobody signed in again in time.",
                captureId: null,
              });

            yield* notifier.notifyGaveUp(signin, runId);

            return failed(
              `Nobody signed in to "${signin.label}" again within ${SIGNIN_WAIT_MAX_MS / 86_400_000} days, so this run stopped waiting. Sign in to it in Comp AI's browser, then press Run now; the next scheduled run tries again too.`,
            );
          }

          yield* notifier.remindLost(signin);

          return yield* waiting(log);
        });

        // Every item the page proves gets the same capture as its proof.
        const items = [config.evidenceId, ...(config.alsoEvidenceIds ?? [])];

        /** Adds the capture as the proof of each of the step's items, as the run's member. */
        const attach = Effect.fnUntraced(function* (
          captureId: string,
          url: string,
          at: string | null,
        ) {
          const proofIds: string[] = [];

          // One proof after another, as the member.
          for (const evidenceId of items) {
            const proofId = createId(ID_PREFIXES.evidence_proof);

            const added = yield* Effect.exit(
              evidence.addProof(
                { userId: actsAs, activeWorkspaceId: workspaceId },
                evidenceId,
                { id: proofId, summary: config.summary, capture_id: captureId },
                "workflow",
              ),
            );

            if (Exit.isFailure(added))
              return failed(
                `Captured ${captureId}, but the proof for ${evidenceId} was refused: ${failureMessage(added, "The proof could not be added.") || "unknown reason"}`,
              );

            proofIds.push(proofId);
          }

          const result: BrowserCaptureResult = {
            kind: "captured",
            output: { capture_id: captureId, proof_id: proofIds[0] ?? "", url },
            log: `Captured ${url}${at ? ` at ${time(at)} UTC` : ""} as ${captureId}; added proof ${proofIds.join(", ")}.`,
          };

          return result;
        });

        /** The step as its sign-in owner's desktop app runs it. */
        const onDesktop = Effect.fnUntraced(function* (lead: string) {
          if (!desktop) return failed("Desktop captures are not set up on this server.");

          if (!signin.ownerUserId)
            return failed(
              `The browser sign-in "${signin.label}" has no owner whose desktop app could capture it.`,
            );

          let job = yield* desktop.forStep(runId, nodeKey);

          // Lost, then saved again: the same job runs again.
          if (job?.status === "failed" && job.failure === "signin_lost") {
            yield* desktop.retry(job.id);
            job = { ...job, status: "pending", failure: null, error: null };
          }

          job ??= yield* desktop.ensure({
            workspaceId,
            signinId: signin.id,
            ownerUserId: signin.ownerUserId,
            runId,
            nodeKey,
            url: config.url,
            expectText: config.expectText ?? null,
            account: config.account ?? null,
            fullPage: config.fullPage,
          });

          if (job.status === "pending") {
            if (signin.status === "needs_login")
              return yield* stillLost(
                `${lead}Waiting for someone to sign in to "${signin.label}" again in Comp AI's browser on its owner's computer. The desktop app captures the page right after.`,
                job.id,
              );

            return yield* waiting(
              `${lead}Waiting for the desktop app of "${signin.label}"'s owner to capture the page; it does at its next check-in.`,
              "desktop",
            );
          }

          if (job.status === "failed" || !job.captureId)
            return failed(
              job.failure === "recipe_stale"
                ? `${job.error ?? "The page changed."} Update the step's expected text, or capture the page again from a chat.`
                : (job.error ?? "The desktop app could not capture the page."),
            );

          return yield* attach(job.captureId, config.url, null);
        });

        // A desktop sign-in's job keeps coming with its owner's check-ins, lost or not: the
        // capture after they sign in again restores it.
        if (signin.runner === "desktop") return yield* onDesktop("");

        if (signin.status === "needs_login")
          return yield* stillLost(`Waiting for someone to sign in to "${signin.label}" again.`);

        if (!hostInSites(hostOf(config.url), signin.sites))
          return failed(`${config.url} is not on the sign-in's site (${signin.sites.join(", ")}).`);

        const outcome = yield* runner.run({
          url: config.url,
          sites: signin.sites,
          cookies: signin.cookies,
          expectText: config.expectText,
          account: config.account,
          purpose: config.summary,
          fullPage: config.fullPage,
        });

        if (!outcome.ok) {
          if (outcome.failure === "judge_unavailable")
            return yield* waiting(
              `${outcome.message} The step asks the agent again in ${JUDGE_RECHECK_MS / 60_000} minutes.`,
              "judge",
              JUDGE_RECHECK_MS,
            );

          // Only a plain sign-in page means the site kept the session to the computer that signed
          // in: "verify it's you" or another account would ask the same on the desktop.
          if (
            outcome.failure === "signin_lost" &&
            (outcome.verdict === undefined || outcome.verdict === "signed_out") &&
            signin.fresh &&
            desktop
          ) {
            yield* vault.useDesktop(workspaceId, signin.id);

            return yield* onDesktop(
              `${outcome.message} The sign-in worked when it was saved, so its site keeps the session to the computer that signed in: its captures now run in its owner's desktop app. `,
            );
          }

          if (outcome.failure === "signin_lost") {
            yield* vault.markLost(workspaceId, signin.id);
            yield* notifier.notifyLost(signin);

            return yield* waiting(
              `${outcome.message} Waiting for a new sign-in to "${signin.label}".`,
            );
          }

          return failed(
            outcome.failure === "recipe_stale"
              ? `${outcome.message} Update the step's expected text, or capture the page again from a chat.`
              : outcome.message,
          );
        }

        // Records the use even with no cookies to keep: the sign-in is no longer fresh.
        yield* vault.saveRotated(workspaceId, signin.id, outcome.cookies);

        const created = yield* Effect.exit(
          captures.create({
            workspaceId,
            // A capture made for one item is proof only for it; one for several names none.
            evidenceId: items.length === 1 ? config.evidenceId : null,
            actor: { kind: "workflow", userId: actsAs, originId: runId, step: nodeKey },
            png: outcome.png,
            facts: outcome.facts,
          }),
        );

        if (Exit.isFailure(created)) {
          if (Cause.hasInterruptsOnly(created.cause)) return yield* Effect.interrupt;

          return failed(failureMessage(created, "The capture could not be stored."));
        }

        return yield* attach(created.value.id, outcome.facts.url, created.value.capturedAt);
      }, dieOnStoreError);

      return CaptureStep.of({ run });
    }),
  );
}
