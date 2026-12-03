import { Option, Schema } from "effect";
import type { OAuthClientKey, OAuthConnect } from "./catalog.ts";
import { ReconnectRequired } from "./oauth.ts";

/**
 * Server-only. OAuth for `oauth` catalog entries (spec 9.1.1): a client the API config holds, and
 * the scopes the entry names. Slack and Google answer the token request differently, so each
 * client has its own reading of the answer; everything else is the same.
 */

/** A connection's tokens. `expires_at` is epoch milliseconds. */
export interface OAuthTokens {
  readonly access_token: string;
  readonly refresh_token?: string | undefined;
  readonly expires_at?: number | undefined;
  readonly scope?: string | undefined;
  readonly token_type?: string | undefined;
}

export const OAuthTokensSchema = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.String),
  expires_at: Schema.optional(Schema.Number),
  scope: Schema.optional(Schema.String),
  token_type: Schema.optional(Schema.String),
});

/** The client id and secret of one `OAuthClientKey`, from the API config. */
export interface OAuthClientSecret {
  readonly id: string;
  readonly secret: string;
}

/** What a finished sign-in gives: the tokens and the upstream account. */
export interface OAuthGrant {
  readonly tokens: OAuthTokens;
  /** The account the tokens act in: Slack's team id; empty when the upstream names none. */
  readonly accountKey: string;
  /** The Slack user who installed the app; null elsewhere. */
  readonly slackUserId: string | null;
}

export class OAuthExchangeError extends Error {
  override readonly name = "OAuthExchangeError";
}

/** `fetch`, or a fake of it in tests. */
export type FetchFn = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/** The browser's authorization URL for an entry. `state` is single-use; the caller checks it. */
export function oauthAuthorizeUrl(
  connect: OAuthConnect,
  client: { readonly id: string },
  redirectUrl: string,
  state: string,
): URL {
  const url = new URL(connect.authorizeUrl);

  url.searchParams.set("client_id", client.id);
  url.searchParams.set("redirect_uri", redirectUrl);
  url.searchParams.set("state", state);

  if (connect.client === "slack") {
    url.searchParams.set("scope", connect.scopes.join(","));

    return url;
  }

  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", connect.scopes.join(" "));
  // A refresh token, every time, so the connection keeps working after the first hour.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");

  return url;
}

const SlackGrant = Schema.Struct({
  ok: Schema.Literal(true),
  access_token: Schema.String.check(Schema.isPattern(/^xoxb-/)),
  team: Schema.Struct({ id: Schema.String.check(Schema.isPattern(/^T[A-Z0-9]+$/)) }),
  authed_user: Schema.optional(
    Schema.Struct({ id: Schema.String.check(Schema.isPattern(/^[UW][A-Z0-9]+$/)) }),
  ),
  scope: Schema.optional(Schema.String),
  refresh_token: Schema.optional(Schema.String),
  expires_in: Schema.optional(Schema.Number),
});

const TokenAnswer = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.String),
  expires_in: Schema.optional(Schema.Number),
  scope: Schema.optional(Schema.String),
  token_type: Schema.optional(Schema.String),
});

const decodeSlack = Schema.decodeUnknownOption(SlackGrant);
const decodeToken = Schema.decodeUnknownOption(TokenAnswer);

const expiresAt = (expiresIn: number | undefined, now: Date) =>
  expiresIn === undefined ? undefined : now.getTime() + expiresIn * 1000;

async function tokenRequest(
  connect: OAuthConnect,
  client: OAuthClientSecret,
  params: Record<string, string>,
  fetchFn: FetchFn,
) {
  const response = await fetchFn(connect.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      ...params,
      client_id: client.id,
      client_secret: client.secret,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  return { ok: response.ok, body: await response.json().catch(() => null) };
}

/** Step 2: redeems the callback's code. Throws `OAuthExchangeError` when the upstream refuses. */
export async function exchangeOAuthCode(
  connect: OAuthConnect,
  client: OAuthClientSecret,
  redirectUrl: string,
  code: string,
  fetchFn: FetchFn,
  now: Date,
): Promise<OAuthGrant> {
  const answer = await tokenRequest(
    connect,
    client,
    { grant_type: "authorization_code", code, redirect_uri: redirectUrl },
    fetchFn,
  );

  if (connect.client === "slack") {
    const grant = decodeSlack(answer.body);

    if (!answer.ok || Option.isNone(grant)) throw new OAuthExchangeError("Slack refused the code");

    const { value } = grant;

    return {
      tokens: {
        access_token: value.access_token,
        refresh_token: value.refresh_token,
        expires_at: expiresAt(value.expires_in, now),
        scope: value.scope,
        token_type: "bot",
      },
      accountKey: value.team.id,
      slackUserId: value.authed_user?.id ?? null,
    };
  }

  const token = decodeToken(answer.body);

  if (!answer.ok || Option.isNone(token)) throw new OAuthExchangeError("The code was refused");

  return {
    tokens: {
      access_token: token.value.access_token,
      refresh_token: token.value.refresh_token,
      expires_at: expiresAt(token.value.expires_in, now),
      scope: token.value.scope,
      token_type: token.value.token_type,
    },
    accountKey: "",
    slackUserId: null,
  };
}

/** Whether the access token is gone or ends within a minute. */
export function tokensExpired(tokens: OAuthTokens, now: Date) {
  return tokens.expires_at !== undefined && tokens.expires_at - 60_000 <= now.getTime();
}

/**
 * New tokens from the refresh token. Throws `ReconnectRequired` when there is none or the
 * upstream no longer accepts it; a network failure throws as it is.
 */
export async function refreshOAuthTokens(
  connect: OAuthConnect,
  client: OAuthClientSecret,
  tokens: OAuthTokens,
  fetchFn: FetchFn,
  now: Date,
  integration: string,
): Promise<OAuthTokens> {
  if (!tokens.refresh_token) throw new ReconnectRequired(integration);

  const answer = await tokenRequest(
    connect,
    client,
    { grant_type: "refresh_token", refresh_token: tokens.refresh_token },
    fetchFn,
  );

  const token = decodeToken(answer.body);

  if (!answer.ok || Option.isNone(token)) throw new ReconnectRequired(integration);

  return {
    access_token: token.value.access_token,
    // Google keeps the refresh token; a rotating upstream sends a new one.
    refresh_token: token.value.refresh_token ?? tokens.refresh_token,
    expires_at: expiresAt(token.value.expires_in, now),
    scope: token.value.scope ?? tokens.scope,
    token_type: token.value.token_type ?? tokens.token_type,
  };
}

export type { OAuthClientKey };
