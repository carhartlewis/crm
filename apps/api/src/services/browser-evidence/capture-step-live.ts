import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect, Exit, Option } from "effect";
import type { Pool } from "pg";
import type { Kv } from "@comp/core/kv";
import type { ConnectionsService } from "../Connections.ts";
import { createSlackApi } from "../connections/slack-tools.ts";
import type { EvidenceService } from "../Evidence.ts";
import type { BrowserCaptureStep } from "../workflow-engine.ts";
import { makeBrowserCaptureStep } from "./capture-step.ts";
import { pgDesktopJobs } from "./desktop-jobs.ts";
import type { CaptureRunner, CaptureStore, SigninVault } from "./contracts.ts";
import { makeSigninNotifier } from "./notify.ts";

/**
 * The browser capture step as the API runs it (ADR 0058): the saved sign-ins, the sandbox runner,
 * the capture store, proofs through `Evidence` from a workflow, and the owner's Slack message when
 * a sign-in is lost.
 */
export function liveBrowserCaptureStep(deps: {
  readonly pool: Pool;
  readonly kv: Pick<Kv, "increment">;
  readonly vault: SigninVault;
  readonly runner: CaptureRunner;
  readonly captures: CaptureStore;
  readonly evidence: Pick<EvidenceService, "addProof">;
  readonly slack: Pick<ConnectionsService["slack"], "botToken">;
  /** The web app's origin, for links. */
  readonly appUrl: string;
  readonly log: (message: string, cause?: unknown) => void;
}): BrowserCaptureStep {
  const notifier = makeSigninNotifier({
    slackUsers: async (workspaceId, userId) => {
      const { rows } = await deps.pool.query<{ team_id: string; slack_user_id: string }>(
        `SELECT team_id, slack_user_id FROM slack_member WHERE workspace_id = $1 AND user_id = $2`,
        [workspaceId, userId],
      );

      return rows.map((row) => ({ teamId: row.team_id, slackUserId: row.slack_user_id }));
    },
    botToken: deps.slack.botToken,
    post: async (token, slackUserId, text) => {
      await createSlackApi(token).postToChannel({ channel: slackUserId, text });
    },
    kv: deps.kv,
    appUrl: deps.appUrl,
    log: deps.log,
  });

  const notifyLost = notifier.lost;

  /** Touches the sign-in's row, so the owner's app shows its notice again. */
  const touch = async (signin: { readonly workspaceId: string; readonly id: string }) => {
    try {
      await deps.vault.remind(signin.workspaceId, signin.id);
    } catch (cause) {
      // A reminder is only a nudge: the task stays, and the step waits either way.
      deps.log("browser sign-ins: the reminder about a lost sign-in failed", cause);
    }
  };

  return makeBrowserCaptureStep({
    vault: deps.vault,
    runner: deps.runner,
    captures: deps.captures,
    addProof: async (input) => {
      const added = await Effect.runPromiseExit(
        deps.evidence.addProof(
          { userId: input.userId, activeWorkspaceId: input.workspaceId },
          input.evidenceId,
          { id: input.proofId, summary: input.summary, capture_id: input.captureId },
          "workflow",
        ),
      );

      if (Exit.isFailure(added))
        throw new Error(
          Option.match(Exit.findErrorOption(added), {
            onNone: () => "The proof could not be added.",
            onSome: (error) => error.message,
          }),
        );
    },
    newProofId: () => createId(ID_PREFIXES.evidence_proof),
    now: Date.now,
    // Sign-ins whose site keeps the session to one computer run in their owner's desktop app.
    desktop: pgDesktopJobs(deps.pool),
    notifyLost,
    remindLost: async (signin) => {
      await touch(signin);
      await notifyLost(signin);
    },
    notifyGaveUp: async (signin, runId) => {
      await touch(signin);
      await notifier.gaveUp(signin, runId);
    },
  });
}
