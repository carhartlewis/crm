import { hostInSites } from "@comp/core/evidence-capture";
import type { BrowserCaptureResult, BrowserCaptureStep } from "../workflow-engine.ts";
import type { CaptureRunner, CaptureStore, OpenedSignin, SigninVault } from "./contracts.ts";
import type { DesktopJobStore } from "./desktop-jobs.ts";

/**
 * A browser capture step (ADR 0058, spec 6): open the saved sign-in, run the browser runner,
 * which asks the agent what the page shows (ADR 0061), store the capture and attach it as proof,
 * all as the member the run acts for. A lost sign-in is
 * marked once (`browser_signin.lost`, which opens the owner's task) and the step waits until the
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

export interface CaptureStepDeps {
  readonly vault: SigninVault;
  readonly runner: CaptureRunner;
  readonly captures: CaptureStore;
  /** Adds the proof as the member, from a workflow; throws with a safe message when refused. */
  readonly addProof: (input: {
    readonly workspaceId: string;
    readonly userId: string;
    readonly evidenceId: string;
    readonly proofId: string;
    readonly summary: string;
    readonly captureId: string;
  }) => Promise<void>;
  readonly newProofId: () => string;
  readonly now: () => number;
  /** Tells the sign-in's owner it was lost (Slack); never throws. */
  readonly notifyLost?: (signin: OpenedSignin) => Promise<void>;
  /**
   * Reminds the owner that a sign-in still needs them, each time a waiting step looks again: the
   * app shows its notification again, and Slack nudges once per window. Never throws.
   */
  readonly remindLost?: (signin: OpenedSignin) => Promise<void>;
  /** Tells the owner that a run stopped waiting for their sign-in; never throws. */
  readonly notifyGaveUp?: (signin: OpenedSignin, runId: string) => Promise<void>;
  /** Desktop capture jobs; absent where the API can't hand jobs to desktop apps. */
  readonly desktop?: Pick<DesktopJobStore, "ensure" | "forStep" | "retry" | "finish">;
}

const message = (cause: unknown, fallback: string) =>
  cause instanceof Error && cause.message ? cause.message : fallback;

const time = (iso: string) => iso.slice(11, 19);

export function makeBrowserCaptureStep(deps: CaptureStepDeps): BrowserCaptureStep {
  return async ({
    workspaceId,
    runId,
    nodeKey,
    actsAs,
    runStartedAt,
    config,
  }): Promise<BrowserCaptureResult> => {
    if (!actsAs)
      return { kind: "failed", error: "This run acts for nobody, so it cannot add proof." };

    const signin = await deps.vault.open(workspaceId, config.signinId);

    if (!signin)
      return {
        kind: "failed",
        error:
          "The browser sign-in this step uses was removed. Save a new one and update the step.",
      };

    if (signin.status === "paused")
      return {
        kind: "failed",
        error: `The browser sign-in "${signin.label}" is paused because its owner left the workspace.`,
      };

    const waiting = (
      log: string,
      reason: "needs_login" | "desktop" | "judge" = "needs_login",
      recheckMs = SIGNIN_RECHECK_MS,
    ): BrowserCaptureResult => ({
      kind: "needs_login",
      signinId: signin.id,
      reason,
      recheckAt: deps.now() + recheckMs,
      log,
    });

    /**
     * A lost sign-in that nobody restored for `SIGNIN_WAIT_MAX_MS` fails the step, with one last
     * message to its owner; before that, each look reminds them.
     */
    const stillLost = async (log: string, jobId?: string): Promise<BrowserCaptureResult> => {
      if (deps.now() - runStartedAt >= SIGNIN_WAIT_MAX_MS) {
        // The desktop app stops trying this step's page too.
        if (jobId)
          await deps.desktop?.finish(jobId, {
            status: "failed",
            failure: "signin_lost",
            error: "Nobody signed in again in time.",
            captureId: null,
          });

        await deps.notifyGaveUp?.(signin, runId);

        return {
          kind: "failed",
          error: `Nobody signed in to "${signin.label}" again within ${SIGNIN_WAIT_MAX_MS / 86_400_000} days, so this run stopped waiting. Sign in to it in Comp AI's browser, then press Run now; the next scheduled run tries again too.`,
        };
      }

      await deps.remindLost?.(signin);

      return waiting(log);
    };

    // Every item the page proves gets the same capture as its proof.
    const items = [config.evidenceId, ...(config.alsoEvidenceIds ?? [])];

    /** Adds the capture as the proof of each of the step's items, as the run's member. */
    const attach = async (
      captureId: string,
      url: string,
      at: string | null,
    ): Promise<BrowserCaptureResult> => {
      const proofIds: string[] = [];

      for (const evidenceId of items) {
        const proofId = deps.newProofId();

        try {
          // oxlint-disable-next-line no-await-in-loop -- one proof after another, as the member.
          await deps.addProof({
            workspaceId,
            userId: actsAs,
            evidenceId,
            proofId,
            summary: config.summary,
            captureId,
          });
        } catch (cause) {
          return {
            kind: "failed",
            error: `Captured ${captureId}, but the proof for ${evidenceId} was refused: ${message(cause, "unknown reason")}`,
          };
        }

        proofIds.push(proofId);
      }

      return {
        kind: "captured",
        output: { capture_id: captureId, proof_id: proofIds[0] ?? "", url },
        log: `Captured ${url}${at ? ` at ${time(at)} UTC` : ""} as ${captureId}; added proof ${proofIds.join(", ")}.`,
      };
    };

    /** The step as its sign-in owner's desktop app runs it. */
    const onDesktop = async (lead: string): Promise<BrowserCaptureResult> => {
      if (!deps.desktop)
        return { kind: "failed", error: "Desktop captures are not set up on this server." };

      if (!signin.ownerUserId)
        return {
          kind: "failed",
          error: `The browser sign-in "${signin.label}" has no owner whose desktop app could capture it.`,
        };

      let job = await deps.desktop.forStep(runId, nodeKey);

      // Lost, then saved again: the same job runs again.
      if (job?.status === "failed" && job.failure === "signin_lost") {
        await deps.desktop.retry(job.id);
        job = { ...job, status: "pending", failure: null, error: null };
      }

      job ??= await deps.desktop.ensure({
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
          return stillLost(
            `${lead}Waiting for someone to sign in to "${signin.label}" again in Comp AI's browser on its owner's computer. The desktop app captures the page right after.`,
            job.id,
          );

        return waiting(
          `${lead}Waiting for the desktop app of "${signin.label}"'s owner to capture the page; it does at its next check-in.`,
          "desktop",
        );
      }

      if (job.status === "failed" || !job.captureId)
        return {
          kind: "failed",
          error:
            job.failure === "recipe_stale"
              ? `${job.error ?? "The page changed."} Update the step's expected text, or capture the page again from a chat.`
              : (job.error ?? "The desktop app could not capture the page."),
        };

      return attach(job.captureId, config.url, null);
    };

    // A desktop sign-in's job keeps coming with its owner's check-ins, lost or not: the capture
    // after they sign in again restores it.
    if (signin.runner === "desktop") return onDesktop("");

    if (signin.status === "needs_login")
      return stillLost(`Waiting for someone to sign in to "${signin.label}" again.`);

    let host = "";

    try {
      host = new URL(config.url).hostname;
    } catch {
      host = "";
    }

    if (!hostInSites(host, signin.sites))
      return {
        kind: "failed",
        error: `${config.url} is not on the sign-in's site (${signin.sites.join(", ")}).`,
      };

    const outcome = await deps.runner.run({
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
        return waiting(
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
        deps.desktop
      ) {
        await deps.vault.useDesktop(workspaceId, signin.id);

        return onDesktop(
          `${outcome.message} The sign-in worked when it was saved, so its site keeps the session to the computer that signed in: its captures now run in its owner's desktop app. `,
        );
      }

      if (outcome.failure === "signin_lost") {
        await deps.vault.markLost(workspaceId, signin.id);
        await deps.notifyLost?.(signin);

        return waiting(`${outcome.message} Waiting for a new sign-in to "${signin.label}".`);
      }

      return {
        kind: "failed",
        error:
          outcome.failure === "recipe_stale"
            ? `${outcome.message} Update the step's expected text, or capture the page again from a chat.`
            : outcome.message,
      };
    }

    // Records the use even with no cookies to keep: the sign-in is no longer fresh.
    await deps.vault.saveRotated(workspaceId, signin.id, outcome.cookies);

    let captureId: string;
    let capturedAt: string;

    try {
      const created = await deps.captures.create({
        workspaceId,
        // A capture made for one item is proof only for it; one for several names none.
        evidenceId: items.length === 1 ? config.evidenceId : null,
        actor: { kind: "workflow", userId: actsAs, originId: runId, step: nodeKey },
        png: outcome.png,
        facts: outcome.facts,
      });

      captureId = created.id;
      capturedAt = created.capturedAt;
    } catch (cause) {
      return { kind: "failed", error: message(cause, "The capture could not be stored.") };
    }

    return attach(captureId, outcome.facts.url, capturedAt);
  };
}
