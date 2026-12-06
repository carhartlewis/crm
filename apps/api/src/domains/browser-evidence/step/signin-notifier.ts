import { Cause, Config, Context, Effect, Layer } from "effect";
import { BrowserSignins } from "../../browser-signins/browser-signins.ts";
import type { OpenedSignin } from "../contracts.ts";
import { SigninNotifierStore } from "./signin-notifier-store.ts";

/**
 * Tells a lost sign-in's owner, in Slack, that its scheduled captures wait for them (ADR 0058).
 * The task (`signin_lost`) is the record; this message is only the nudge. One message per
 * sign-in per loss window, even when several runs find it lost at once. Members who did not link
 * Slack get no message; the desktop app shows its own notification from the synced row, which a
 * reminder touches so the app shows it again (ADR 0061).
 */

/** How long one loss's message stays the only one. */
export const NOTIFY_WINDOW_SECONDS = 6 * 3600;

/** How long a run's last message stays the only one. */
const GAVE_UP_WINDOW_SECONDS = 30 * 24 * 3600;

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

export interface SigninNotifierService {
  /** Messages the sign-in's owner once per loss window; never fails. */
  readonly notifyLost: (signin: Owner) => Effect.Effect<void>;
  /**
   * Reminds the owner that a sign-in still needs them, each time a waiting step looks again: the
   * app shows its notification again, and Slack nudges once per loss window. Never fails.
   */
  readonly remindLost: (signin: Owner) => Effect.Effect<void>;
  /** Tells the owner that a run stopped waiting for their sign-in, once per run; never fails. */
  readonly notifyGaveUp: (signin: Owner, runId: string) => Effect.Effect<void>;
}

/** The web app's origin, for the link: the API's auth origin, which the app proxies. */
const AppUrl = Config.URL("BETTER_AUTH_URL");

export class SigninNotifier extends Context.Service<SigninNotifier, SigninNotifierService>()(
  "@comp/api/browser-evidence/SigninNotifier",
) {
  /** Needs `SigninNotifierStore`, `BrowserSignins`, and `BETTER_AUTH_URL` from the config. */
  static readonly layer = Layer.effect(
    SigninNotifier,
    Effect.gen(function* () {
      const store = yield* SigninNotifierStore;
      const vault = yield* BrowserSignins;
      const appUrl = (yield* AppUrl).origin;

      /** Sends `text` to the owner's linked Slack users once per `key` and window. */
      const send = Effect.fnUntraced(
        function* (signin: Owner, text: string, key: string, windowSeconds: number) {
          if (!signin.ownerUserId) return;

          const first = (yield* store.count(key, windowSeconds)) === 1;

          if (!first) return;

          const users = yield* store.slackUsers(signin.workspaceId, signin.ownerUserId);

          // One Slack team, then one message per linked Slack user, after another.
          for (const user of users) {
            const token = yield* store.botToken(user.teamId);

            if (token) yield* store.post(token, user.slackUserId, text);
          }
        },
        // The task stays the record; a failed nudge never fails the run.
        Effect.catch((error) =>
          Effect.logWarning(
            "browser sign-ins: the Slack message about a lost sign-in failed",
            error.cause,
          ),
        ),
      );

      /** Touches the sign-in's row, so the owner's app shows its notice again. */
      const touch = (signin: Owner) =>
        vault.remind(signin.workspaceId, signin.id).pipe(
          // A reminder is only a nudge: the task stays, and the step waits either way.
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logWarning(
                  "browser sign-ins: the reminder about a lost sign-in failed",
                  cause,
                ),
          ),
        );

      const notifyLost = Effect.fn("SigninNotifier.notifyLost")(function* (signin: Owner) {
        yield* send(
          signin,
          signinLostText(signin, appUrl),
          `notify:signin_lost:${signin.id}`,
          NOTIFY_WINDOW_SECONDS,
        );
      });

      const remindLost = Effect.fn("SigninNotifier.remindLost")(function* (signin: Owner) {
        yield* touch(signin);
        yield* notifyLost(signin);
      });

      const notifyGaveUp = Effect.fn("SigninNotifier.notifyGaveUp")(function* (
        signin: Owner,
        runId: string,
      ) {
        yield* touch(signin);
        yield* send(
          signin,
          signinGaveUpText(signin, appUrl),
          `notify:signin_gave_up:${runId}`,
          GAVE_UP_WINDOW_SECONDS,
        );
      });

      return SigninNotifier.of({ notifyLost, remindLost, notifyGaveUp });
    }),
  );
}
