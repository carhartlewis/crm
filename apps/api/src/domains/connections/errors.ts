/**
 * The connections domain's own failures (ADR 0062). Failures a member can act on cross HTTP as
 * `@comp/core/api` errors (`Invalid`, `UpstreamUnavailable` …); these stay in the API.
 */
import { Schema } from "effect";

/** AWS did not answer, or answered something we cannot read. Carries no AWS text. */
export class StsUnavailable extends Schema.TaggedError<StsUnavailable>()("StsUnavailable", {
  message: Schema.String,
}) {}

/** The provider of an `api-key` entry did not answer, or answered with a server error. */
export class ApiKeyUnavailable extends Schema.TaggedError<ApiKeyUnavailable>()(
  "ApiKeyUnavailable",
  { message: Schema.String },
) {}

/** A stored or pending value does not open: not ours, for another record, or corrupt. */
export class CredentialUnreadable extends Schema.TaggedError<CredentialUnreadable>()(
  "CredentialUnreadable",
  { message: Schema.String },
) {}

/** An OAuth or MCP OAuth exchange with an app failed. `cause` is logged, never shown. */
export class OAuthFailed extends Schema.TaggedError<OAuthFailed>()("OAuthFailed", {
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

/**
 * The app no longer accepts the stored grant: the connection needs a reconnect. Named
 * `ReconnectRequired`, as `@comp/integrations` names a lost grant, so the gateway tells the agent
 * to connect again.
 */
export class GrantRefused extends Schema.TaggedError<GrantRefused>()("GrantRefused", {
  message: Schema.String,
}) {
  override readonly name = "ReconnectRequired";
}

/** Comp AI's Slack app is not configured on this server, so Link Slack cannot start. */
export class SlackNotConfigured extends Schema.TaggedError<SlackNotConfigured>()(
  "SlackNotConfigured",
  { message: Schema.String },
) {}

/** A sign-in from the desktop app named a loopback port or state that is not valid. */
export class InvalidDesktopCallback extends Schema.TaggedError<InvalidDesktopCallback>()(
  "InvalidDesktopCallback",
  { message: Schema.String },
) {}

/** Link Slack did not link the member's Slack user; the message is safe to show. */
export class SlackLinkFailed extends Schema.TaggedError<SlackLinkFailed>()("SlackLinkFailed", {
  message: Schema.String,
}) {}
