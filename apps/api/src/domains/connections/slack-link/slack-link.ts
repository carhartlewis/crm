import { randomBytes } from "node:crypto";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { dieOnStoreError } from "../../../platform/failures.ts";
import { Connections } from "../connections.ts";
import { InvalidDesktopCallback, SlackLinkFailed, SlackNotConfigured } from "../errors.ts";
import { SlackOAuth } from "./slack-oauth.ts";

/**
 * Link Slack (spec 9.1.1). The company's Slack is a workspace connection of the `slack` entry, which
 * an owner or admin installs on the Slack vendor (`Connections`); its bot token is in the
 * connection's sealed credentials and its team id in `account_key`. Here each member links their
 * own Slack user once (Link Slack, Personal settings → Connections): the Slack sign-in returns
 * `team.id` and `authed_user.id`, and `Connections.slack.link` writes a `slack_member` row. The
 * Slack channel finds the member through that row and replies with the bot token of the team's
 * connection. A sign-in from the desktop app returns to its loopback listener with a one-time
 * handoff, which only the initiating member and workspace redeem.
 */

/** The member who links their Slack user, in their active workspace. */
export interface SlackLinkMember {
  readonly userId: string;
  readonly workspaceId: string;
}

/** The desktop app's loopback listener (RFC 8252) that a sign-in from the app returns to. */
export interface DesktopReturn {
  readonly port: number;
  readonly state: string;
}

export type LinkOutcome = { readonly ok: true } | { readonly ok: false; readonly message: string };

/** Where Slack's redirect sends the browser next. */
export type SlackCallbackAnswer =
  | {
      readonly to: "desktop";
      readonly desktop: DesktopReturn;
      readonly result: { readonly code: string } | { readonly error: string };
    }
  | { readonly to: "settings"; readonly outcome: LinkOutcome };

export interface SlackLinkService {
  /**
   * Slack's sign-in URL for the member, with the pending sign-in kept for 10 minutes. `desktop`
   * is the app's listener for a sign-in from the desktop app; `"malformed"` is one that did not
   * decode.
   */
  readonly connect: (
    member: SlackLinkMember,
    desktop: DesktopReturn | "malformed" | null,
  ) => Effect.Effect<{ readonly url: string }, SlackNotConfigured | InvalidDesktopCallback>;
  /**
   * Slack's redirect with the sign-in's `state` and `code`. A sign-in from the desktop app goes
   * back to the app with a handoff; one from the web app links the signed-in member, whom
   * `member` reads (null without a session and an active workspace).
   */
  readonly callback: (
    state: string,
    code: string | null,
    member: Effect.Effect<SlackLinkMember | null>,
  ) => Effect.Effect<SlackCallbackAnswer>;
  /** Links the member's Slack user with the desktop app's handoff. */
  readonly redeem: (
    member: SlackLinkMember,
    handoff: string,
  ) => Effect.Effect<void, SlackLinkFailed>;
}

const failed = { ok: false, message: "failed" } as const;

const expired = "Slack authorization expired or failed. Link Slack again.";

/** How long a pending sign-in, and a desktop handoff, wait. */
const PENDING_SECONDS = 600;
const HANDOFF_SECONDS = 120;

/** The Redis key of a sign-in's pending caller. */
const pendingKey = (state: string) => "slack:oauth:" + state;

/** The Redis key of a desktop handoff: only the initiating member and workspace redeem it. */
const handoffKey = (handoff: string, userId: string, workspaceId: string) =>
  "slack:redeem:" + handoff + ":" + userId + ":" + workspaceId;

const secret = () => randomBytes(32).toString("hex");

/** Back to Personal settings → Connections, with the outcome. */
const settings = (outcome: LinkOutcome): SlackCallbackAnswer => ({ to: "settings", outcome });

/** A pending sign-in from the desktop app: its member and the app's listener. */
const desktopPending = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      userId: Schema.String,
      workspaceId: Schema.String,
      port: Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 })),
      state: Schema.String.check(Schema.isPattern(/^[\w-]{16,128}$/)),
    }),
  ),
);

export class SlackLink extends Context.Service<SlackLink, SlackLinkService>()(
  "@comp/api/connections/SlackLink",
) {
  /** Needs `SlackOAuth` and `Connections`. */
  static readonly layer = Layer.effect(
    SlackLink,
    Effect.gen(function* () {
      const oauth = yield* SlackOAuth;
      const connections = yield* Connections;

      /** Redeems the code and links the member's Slack user. */
      const link = Effect.fnUntraced(function* (code: string, member: SlackLinkMember) {
        const granted = yield* oauth.exchange(code);

        if (Option.isNone(granted)) return failed;

        // The user token Slack also returns is never kept: the link needs only who they are.
        return yield* connections.slack.link(
          member,
          granted.value.teamId,
          granted.value.slackUserId,
        );
      });

      const connect = Effect.fn("SlackLink.connect")(function* (
        member: SlackLinkMember,
        desktop: DesktopReturn | "malformed" | null,
      ) {
        if (!oauth.configured)
          return yield* new SlackNotConfigured({
            message: "Slack is not configured for Comp AI yet.",
          });

        const state = secret();

        if (desktop === "malformed")
          return yield* new InvalidDesktopCallback({ message: "Invalid desktop callback" });

        const pending = desktop
          ? { userId: member.userId, workspaceId: member.workspaceId, ...desktop }
          : [member.userId, member.workspaceId];

        yield* oauth.put(pendingKey(state), JSON.stringify(pending), PENDING_SECONDS);

        return { url: oauth.authorizeUrl(state).href };
      }, dieOnStoreError);

      const callback = Effect.fn("SlackLink.callback")(function* (
        state: string,
        code: string | null,
        member: Effect.Effect<SlackLinkMember | null>,
      ) {
        if (!/^[a-f0-9]{64}$/.test(state) || !oauth.configured) return settings(failed);

        const pending = yield* oauth.take(pendingKey(state));
        const desktop = Option.getOrNull(desktopPending(pending));

        if (desktop) {
          const { userId, workspaceId } = desktop;
          const handoff = secret();

          if (code)
            yield* oauth.put(handoffKey(handoff, userId, workspaceId), code, HANDOFF_SECONDS);

          return {
            to: "desktop",
            desktop: { port: desktop.port, state: desktop.state },
            result: code ? { code: handoff } : { error: "denied" },
          } satisfies SlackCallbackAnswer;
        }

        const who = yield* member;

        if (!code || !who || pending !== JSON.stringify([who.userId, who.workspaceId]))
          return settings(failed);

        return settings(yield* link(code, who));
      }, dieOnStoreError);

      const redeem = Effect.fn("SlackLink.redeem")(function* (
        member: SlackLinkMember,
        handoff: string,
      ) {
        const code = yield* oauth.take(handoffKey(handoff, member.userId, member.workspaceId));

        if (!code) return yield* new SlackLinkFailed({ message: expired });

        const linked = yield* link(code, member);

        if (!linked.ok)
          return yield* new SlackLinkFailed({
            message: linked.message === failed.message ? expired : linked.message,
          });
      }, dieOnStoreError);

      return SlackLink.of({ connect, callback, redeem });
    }),
  );
}
