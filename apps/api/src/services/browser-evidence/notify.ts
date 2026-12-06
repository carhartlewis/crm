import type { Kv } from "@comp/core/kv";
import type { OpenedSignin } from "./contracts.ts";

/**
 * Tells a lost sign-in's owner, in Slack, that its scheduled captures wait for them (ADR 0058).
 * The task (`signin_lost`) is the record; this message is only the nudge. One message per
 * sign-in per loss window, even when several runs find it lost at once. Members who did not link
 * Slack get no message; the desktop app shows its own notification from the synced row.
 */

/** How long one loss's message stays the only one. */
export const NOTIFY_WINDOW_SECONDS = 6 * 3600;

export interface SigninNotifierDeps {
  /** The member's linked Slack users in the workspace. */
  readonly slackUsers: (
    workspaceId: string,
    userId: string,
  ) => Promise<readonly { readonly teamId: string; readonly slackUserId: string }[]>;
  /** The bot token of the team's Slack connection, or null. */
  readonly botToken: (teamId: string) => Promise<string | null>;
  /** Posts a direct message from the bot to a Slack user. */
  readonly post: (token: string, slackUserId: string, text: string) => Promise<void>;
  readonly kv: Pick<Kv, "increment">;
  /** The web app's origin, for the link. */
  readonly appUrl: string;
  readonly log: (message: string, cause?: unknown) => void;
}

/** Where the message sends the owner: Comp AI, where any chat's browser can sign in again. */
export const signinLink = (appUrl: string) => `${appUrl.replace(/\/$/, "")}/`;

export function signinLostText(signin: Pick<OpenedSignin, "id" | "label">, appUrl: string) {
  return `Login required: your sign-in to ${signin.label} expired, so its scheduled evidence captures are waiting. Sign in to ${signin.label} again in a Comp AI chat's browser and they carry on by themselves: ${signinLink(appUrl)}`;
}

/** The last message when a run stops waiting for a sign-in (ADR 0061). */
export function signinGaveUpText(signin: Pick<OpenedSignin, "label">, appUrl: string) {
  return `Evidence capture stopped: nobody signed in to ${signin.label} again for a week, so a scheduled capture gave up. Sign in to ${signin.label} in a Comp AI chat's browser, then press Run now on the workflow: ${signinLink(appUrl)}`;
}

type Owner = Pick<OpenedSignin, "id" | "workspaceId" | "ownerUserId" | "label">;

export function makeSigninNotifier(deps: SigninNotifierDeps) {
  /** Sends `text` to the owner's linked Slack users once per `key` and window. */
  const send = async (signin: Owner, text: string, key: string, windowSeconds: number) => {
    if (!signin.ownerUserId) return;

    try {
      const first = (await deps.kv.increment(key, windowSeconds)) === 1;

      if (!first) return;

      const users = await deps.slackUsers(signin.workspaceId, signin.ownerUserId);

      for (const user of users) {
        // oxlint-disable-next-line no-await-in-loop -- one Slack team after another.
        const token = await deps.botToken(user.teamId);

        // oxlint-disable-next-line no-await-in-loop -- one message per linked Slack user.
        if (token) await deps.post(token, user.slackUserId, text);
      }
    } catch (cause) {
      // The task stays the record; a failed nudge never fails the run.
      deps.log("browser sign-ins: the Slack message about a lost sign-in failed", cause);
    }
  };

  return {
    /** The loss, or a reminder: once per sign-in per `NOTIFY_WINDOW_SECONDS`. */
    lost: (signin: Owner) =>
      send(
        signin,
        signinLostText(signin, deps.appUrl),
        `notify:signin_lost:${signin.id}`,
        NOTIFY_WINDOW_SECONDS,
      ),
    /** A run that stopped waiting: once per run. */
    gaveUp: (signin: Owner, runId: string) =>
      send(
        signin,
        signinGaveUpText(signin, deps.appUrl),
        `notify:signin_gave_up:${runId}`,
        30 * 24 * 3600,
      ),
  };
}
