import type { BatchKv } from "@comp/core/kv";
import { Effect, Option, Redacted, Schema } from "effect";
import { storeCall } from "../../../platform/failures.ts";
import type { SlackOAuthService } from "./slack-oauth.ts";

/**
 * Link Slack's sign-in (spec 9.1.1) over Redis and Slack's OAuth endpoint: the pending sign-in
 * under its `state`, the desktop handoff, and the code exchange. A Redis or network failure is a
 * `StoreError`, which `SlackLink` makes a defect (a 500).
 */

/** Link Slack asks for the member's identity only; the bot comes from the workspace's install. */
const LINK_USER_SCOPE = "identity.basic";

const grant = Schema.decodeUnknownOption(
  Schema.Struct({
    ok: Schema.Literal(true),
    team: Schema.Struct({ id: Schema.String.check(Schema.isPattern(/^T[A-Z0-9]+$/)) }),
    authed_user: Schema.Struct({ id: Schema.String.check(Schema.isPattern(/^[UW][A-Z0-9]+$/)) }),
  }),
);

/** The Slack app's client, when it is configured. */
interface Client {
  readonly id: string;
  readonly secret: Redacted.Redacted<string>;
}

/** The settings Link Slack reads (`AppConfig`). */
export interface SlackSettings {
  readonly webOrigin: URL;
  readonly slackClientId: Option.Option<string>;
  readonly slackClientSecret: Option.Option<Redacted.Redacted<string>>;
}

export function slackOAuthAdapter(config: SlackSettings, kv: BatchKv): SlackOAuthService {
  const callback = new URL("/api/slack/callback", config.webOrigin).href;

  const client: Client | null =
    Option.isSome(config.slackClientId) && Option.isSome(config.slackClientSecret)
      ? { id: config.slackClientId.value, secret: config.slackClientSecret.value }
      : null;

  return {
    configured: client !== null,
    authorizeUrl: (state) => {
      const url = new URL("https://slack.com/oauth/v2/authorize");

      url.search = new URLSearchParams({
        client_id: client?.id ?? "",
        user_scope: LINK_USER_SCOPE,
        redirect_uri: callback,
        state,
      }).toString();

      return url;
    },
    put: (key, value, seconds) => storeCall("slack.put", () => kv.set(key, value, seconds)),
    take: (key) => storeCall("slack.take", () => kv.take(key)),
    exchange: (code) =>
      client === null
        ? Effect.succeed(Option.none())
        : storeCall("slack.exchange", async () => {
            const response = await fetch("https://slack.com/api/oauth.v2.access", {
              method: "POST",
              body: new URLSearchParams({
                client_id: client.id,
                client_secret: Redacted.value(client.secret),
                code,
                redirect_uri: callback,
              }),
            });

            const result = grant(await response.json().catch(() => null));

            return response.ok
              ? Option.map(result, (granted) => ({
                  teamId: granted.team.id,
                  slackUserId: granted.authed_user.id,
                }))
              : Option.none();
          }),
  };
}
