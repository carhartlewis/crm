import { Context, Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware } from "effect/http-api";
import { BodyHint } from "./agent-token.ts";
import { BadRequest, Missing, NotConfigured, NotSignedIn, noStore, Refused } from "./failures.ts";

/**
 * Slack (spec 9.1.1): the member links their own Slack user (Link Slack, Personal settings →
 * Connections), and the signed Slack channel resolves an installation or the person behind a DM.
 * Every answer is `{ message }` on failure and never cached. The OAuth redirect itself is a raw
 * route (`slack-routes.ts`).
 */

/** The member linking Slack: the session's user, in its active workspace. */
export class SlackMember extends Context.Service<
  SlackMember,
  { readonly userId: string; readonly workspaceId: string }
>()("@comp/api/http/SlackMember") {}

/** The web app's origin and a session with an active workspace. */
export class SlackSession extends HttpApiMiddleware.Service<
  SlackSession,
  { provides: SlackMember }
>()("@comp/api/http/SlackSession", {
  error: [noStore(Refused), noStore(NotSignedIn), noStore(BadRequest)],
}) {}

/** The Slack channel's shared secret (`AGENT_PROXY_SECRET`) as the bearer token. */
export class SlackChannel extends HttpApiMiddleware.Service<SlackChannel>()(
  "@comp/api/http/SlackChannel",
  { error: [noStore(NotSignedIn), noStore(BadRequest)] },
) {}

const Linked = Schema.Struct({});

export class SlackApi extends HttpApiGroup.make("slack").add(
  /** Starts Link Slack: the Slack sign-in URL (with `?port=&state=` from the desktop app). */
  HttpApiEndpoint.post("connect", "/api/slack/connect", {
    success: Schema.Struct({ url: Schema.String }),
    error: noStore(NotConfigured),
  }).middleware(SlackSession),
  HttpApiEndpoint.delete("unlink", "/api/slack/connect", { success: Linked }).middleware(
    SlackSession,
  ),
  /** The desktop app redeems the handoff its loopback received. */
  HttpApiEndpoint.post("redeem", "/api/slack/redeem", {
    payload: Schema.Struct({ handoff: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)) }),
    success: Linked,
  })
    .middleware(SlackSession)
    .annotate(BodyHint, "Invalid Slack connection"),
  /** The team's bot token, or with `?user=` the member behind a DM. */
  HttpApiEndpoint.get("channel", "/api/agent/slack", {
    query: {
      team: Schema.String.check(Schema.isPattern(/^T[A-Z0-9]+$/)),
      user: Schema.optional(Schema.String.check(Schema.isPattern(/^[UW][A-Z0-9]+$/))),
    },
    success: Schema.Unknown,
    error: noStore(Missing),
  }).middleware(SlackChannel),
) {}
