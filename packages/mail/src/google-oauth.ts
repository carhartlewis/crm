/**
 * Google OAuth 2.0 for Gmail, server-only. It makes the consent URL (authorization code with
 * PKCE S256, `state`, offline access and incremental grants), exchanges the code, refreshes and
 * revokes tokens, reads which scopes the person really granted, and reads the mailbox identity
 * from the `id_token`. Granular consent lets a person untick a scope, so callers always read
 * `grantedScopes` and never assume they got what they asked for.
 *
 * `fetch` and the clock are injected. Nothing here reads env vars or stores tokens.
 */
import { createHash } from "node:crypto";
import { Effect, Option, Schema } from "effect";
import { base64UrlDecode, base64UrlEncode, decodeText } from "./encoding.ts";

export const GOOGLE_AUTHORIZATION_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const GOOGLE_REVOCATION_ENDPOINT = "https://oauth2.googleapis.com/revoke";

/** The scopes the CRM asks for. `email` comes back as `userinfo.email` in the token's `scope`. */
export const GOOGLE_SCOPES = {
  openid: "openid",
  email: "email",
  userinfoEmail: "https://www.googleapis.com/auth/userinfo.email",
  gmailSend: "https://www.googleapis.com/auth/gmail.send",
  gmailReadonly: "https://www.googleapis.com/auth/gmail.readonly",
  gmailCompose: "https://www.googleapis.com/auth/gmail.compose",
  gmailModify: "https://www.googleapis.com/auth/gmail.modify",
  mailFull: "https://mail.google.com/",
} as const;

/** What the CRM asks for on connect: send + read, and the identity of the mailbox. */
export const GMAIL_CONNECT_SCOPES: ReadonlyArray<string> = [
  GOOGLE_SCOPES.openid,
  GOOGLE_SCOPES.email,
  GOOGLE_SCOPES.gmailSend,
  GOOGLE_SCOPES.gmailReadonly,
];

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

// --- PKCE and state -------------------------------------------------------------------------

export type RandomBytes = (length: number) => Uint8Array;

const secureRandom: RandomBytes = (length) => crypto.getRandomValues(new Uint8Array(length));

/** A PKCE code verifier: 32 random bytes as base64url, 43 characters (RFC 7636 §4.1). */
export function createCodeVerifier(random: RandomBytes = secureRandom): string {
  return base64UrlEncode(random(32));
}

/** The S256 code challenge for a verifier: base64url(SHA-256(verifier)) (RFC 7636 §4.2). */
export function codeChallengeS256(verifier: string): string {
  return base64UrlEncode(new Uint8Array(createHash("sha256").update(verifier, "ascii").digest()));
}

/** An unguessable `state` value: 32 random bytes as base64url. */
export function createState(random: RandomBytes = secureRandom): string {
  return base64UrlEncode(random(32));
}

// --- Authorization URL ----------------------------------------------------------------------

/**
 * Google's `prompt`. `"none"` cannot be combined with another value. Google returns a refresh
 * token only on the first consent, so a reconnect must ask for `consent` again to get one.
 */
export type GooglePrompt = "none" | ReadonlyArray<"consent" | "select_account">;

export interface AuthorizationUrlInput {
  readonly clientId: string;
  readonly redirectUri: string;
  readonly state: string;
  /** From `codeChallengeS256(verifier)`. Keep the verifier server-side until the callback. */
  readonly codeChallenge: string;
  readonly scopes?: ReadonlyArray<string>;
  /** Defaults to `["consent"]`, so every connect returns a refresh token. */
  readonly prompt?: GooglePrompt;
  /** Pre-fills the account chooser with this address. */
  readonly loginHint?: string;
  /** Limits the account chooser to one Workspace domain. Not a security check: read `hd`. */
  readonly hostedDomain?: string;
}

/** The consent URL: code flow, PKCE S256, offline access and incremental grants. */
export function authorizationUrl(input: AuthorizationUrlInput): string {
  const url = new URL(GOOGLE_AUTHORIZATION_ENDPOINT);
  const prompt = input.prompt ?? ["consent"];
  const scopes = input.scopes ?? GMAIL_CONNECT_SCOPES;

  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", [...new Set(scopes)].join(" "));
  url.searchParams.set("state", input.state);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("include_granted_scopes", "true");

  const promptValue = prompt === "none" ? "none" : [...new Set(prompt)].join(" ");

  if (promptValue) url.searchParams.set("prompt", promptValue);

  if (input.loginHint) url.searchParams.set("login_hint", input.loginHint);

  if (input.hostedDomain) url.searchParams.set("hd", input.hostedDomain);

  return url.toString();
}

/** What Google sent back to the redirect URI. */
export type AuthorizationCallback =
  | {
      readonly kind: "code";
      readonly code: string;
      readonly state: string;
      readonly grantedScopes: GrantedScopes;
    }
  | {
      readonly kind: "error";
      /** `access_denied` when the person cancelled. */
      readonly error: string;
      readonly state: string | null;
    };

/** Reads the redirect's query. Returns null when it is neither a code nor an error. */
export function readAuthorizationCallback(
  params: URLSearchParams | URL | string,
): AuthorizationCallback | null {
  const search =
    params instanceof URLSearchParams
      ? params
      : params instanceof URL
        ? params.searchParams
        : new URL(params).searchParams;

  const state = search.get("state");
  const error = search.get("error");

  if (error) return { kind: "error", error, state };

  const code = search.get("code");

  if (!code || !state) return null;

  return {
    kind: "code",
    code,
    state,
    grantedScopes: parseGrantedScopes(search.get("scope") ?? ""),
  };
}

// --- Granted scopes -------------------------------------------------------------------------

export interface GrantedScopes {
  /** Every scope Google reported, in its order, without duplicates. */
  readonly scopes: ReadonlyArray<string>;
  /** `messages.send` is allowed (`gmail.send`, `gmail.compose`, `gmail.modify` or full mail). */
  readonly send: boolean;
  /** Messages and history can be read (`gmail.readonly`, `gmail.modify` or full mail). */
  readonly read: boolean;
  /** The `id_token` carries the address (`email` / `userinfo.email`). */
  readonly email: boolean;
  readonly openid: boolean;
}

export type MailAccess = "send_and_read" | "send" | "read" | "none";

/**
 * Parses a space-separated `scope` (token response or callback). Granular consent can drop
 * `gmail.readonly`; the mailbox then only sends and logs mail the CRM sent.
 */
export function parseGrantedScopes(scope: string): GrantedScopes {
  const scopes = [...new Set(scope.split(/\s+/).filter(Boolean))];
  const has = (value: string) => scopes.includes(value);
  const full = has(GOOGLE_SCOPES.mailFull);
  const modify = has(GOOGLE_SCOPES.gmailModify);

  return {
    scopes,
    send: full || modify || has(GOOGLE_SCOPES.gmailCompose) || has(GOOGLE_SCOPES.gmailSend),
    read: full || modify || has(GOOGLE_SCOPES.gmailReadonly),
    email: has(GOOGLE_SCOPES.email) || has(GOOGLE_SCOPES.userinfoEmail),
    openid: has(GOOGLE_SCOPES.openid),
  };
}

export function mailAccess(granted: GrantedScopes): MailAccess {
  if (granted.send && granted.read) return "send_and_read";

  if (granted.send) return "send";

  return granted.read ? "read" : "none";
}

// --- id_token -------------------------------------------------------------------------------

export interface IdTokenIdentity {
  /** Google's stable account id. Use it, not the address, to know the same account again. */
  readonly sub: string;
  readonly email: string | null;
  readonly emailVerified: boolean;
  /** The Google Workspace domain, or null for a consumer account. */
  readonly hostedDomain: string | null;
}

const IdTokenClaims = Schema.Struct({
  iss: Schema.String,
  aud: Schema.String,
  sub: Schema.String,
  exp: Schema.Number,
  email: Schema.optional(Schema.String),
  email_verified: Schema.optional(Schema.Union([Schema.Boolean, Schema.String])),
  hd: Schema.optional(Schema.String),
});

const GOOGLE_ISSUERS = new Set(["accounts.google.com", "https://accounts.google.com"]);

/**
 * Reads the identity from an `id_token` that came straight from Google's token endpoint over
 * TLS. The signature check is not needed there (OpenID Connect Core §3.1.3.7), but issuer,
 * audience and expiry are checked. Never use it for a token that came from anywhere else.
 */
export function readIdToken(
  idToken: string,
  options: { readonly clientId: string; readonly now: number },
): IdTokenIdentity | null {
  const payload = idToken.split(".")[1];

  if (!payload) return null;

  const claims = Option.getOrNull(
    Schema.decodeUnknownOption(Schema.fromJsonString(IdTokenClaims))(
      decodeText(base64UrlDecode(payload)),
    ),
  );

  if (!claims) return null;

  if (!GOOGLE_ISSUERS.has(claims.iss) || claims.aud !== options.clientId) return null;

  // A minute of leeway for clock skew.
  if (claims.exp * 1000 + 60_000 < options.now) return null;

  return {
    sub: claims.sub,
    email: claims.email?.toLowerCase() ?? null,
    emailVerified: claims.email_verified === true || claims.email_verified === "true",
    hostedDomain: claims.hd?.toLowerCase() ?? null,
  };
}

// --- Token endpoint -------------------------------------------------------------------------

export type GoogleOAuthFailure =
  /** The code, verifier or refresh token is no longer valid: the person must reconnect. */
  | "invalid_grant"
  /** Our client id or secret was refused. A configuration problem, not the person's. */
  | "invalid_client"
  | "invalid_request"
  | "rate_limited"
  /** The response was not what Google documents. */
  | "malformed"
  /** A network failure or a 5xx. Try again later. */
  | "upstream";

export class GoogleOAuthError extends Schema.TaggedError<GoogleOAuthError>()("GoogleOAuthError", {
  reason: Schema.Literals([
    "invalid_grant",
    "invalid_client",
    "invalid_request",
    "rate_limited",
    "malformed",
    "upstream",
  ]),
  status: Schema.Number,
  message: Schema.String,
}) {}

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  expires_in: Schema.Number,
  token_type: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String),
  refresh_token: Schema.optional(Schema.String),
  refresh_token_expires_in: Schema.optional(Schema.Number),
  id_token: Schema.optional(Schema.String),
});

const ErrorResponse = Schema.Struct({
  error: Schema.String,
  error_description: Schema.optional(Schema.String),
});

export interface GoogleTokens {
  readonly accessToken: string;
  /** Epoch milliseconds, from the injected clock at the time of the response. */
  readonly expiresAt: number;
  /** Present on the first consent (and with `prompt=consent`); refreshes usually omit it. */
  readonly refreshToken: string | null;
  /** Set only when Google limits the refresh token's life (time-based access). */
  readonly refreshTokenExpiresAt: number | null;
  readonly grantedScopes: GrantedScopes;
  readonly identity: IdTokenIdentity | null;
}

export interface GoogleOAuthConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly fetch?: FetchLike;
  /** Epoch milliseconds. Defaults to `Date.now`. */
  readonly now?: () => number;
}

export interface GoogleOAuth {
  readonly authorizationUrl: (
    input: Omit<AuthorizationUrlInput, "clientId" | "redirectUri">,
  ) => string;
  readonly exchangeCode: (input: {
    readonly code: string;
    readonly codeVerifier: string;
  }) => Effect.Effect<GoogleTokens, GoogleOAuthError>;
  /**
   * New access token from a refresh token. When Google sends no new refresh token, keep the
   * old one. `invalid_grant` means it was revoked or expired: mark the mailbox for reconnect.
   */
  readonly refresh: (refreshToken: string) => Effect.Effect<GoogleTokens, GoogleOAuthError>;
  /** Revokes a refresh or access token (and with it the whole grant). Already invalid is fine. */
  readonly revoke: (token: string) => Effect.Effect<void, GoogleOAuthError>;
}

function errorBody(text: string) {
  return Option.getOrNull(Schema.decodeUnknownOption(Schema.fromJsonString(ErrorResponse))(text));
}

function failureFor(status: number, error: string | null): GoogleOAuthFailure {
  if (error === "invalid_grant") return "invalid_grant";

  if (error === "invalid_client" || error === "unauthorized_client") return "invalid_client";

  if (status === 429) return "rate_limited";

  if (status >= 500) return "upstream";

  return "invalid_request";
}

function failure(status: number, text: string) {
  const body = errorBody(text);

  return new GoogleOAuthError({
    reason: failureFor(status, body?.error ?? null),
    status,
    message: body
      ? `${body.error}${body.error_description ? `: ${body.error_description}` : ""}`
      : `Google's OAuth endpoint answered ${status}.`,
  });
}

export function createGoogleOAuth(config: GoogleOAuthConfig): GoogleOAuth {
  const fetchImpl = config.fetch ?? fetch;
  const now = config.now ?? Date.now;

  const post = (url: string, body: URLSearchParams) =>
    Effect.tryPromise({
      try: async (signal) => {
        const response = await fetchImpl(url, {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            accept: "application/json",
          },
          body,
          signal,
        });

        return { status: response.status, ok: response.ok, text: await response.text() };
      },
      catch: (cause) =>
        new GoogleOAuthError({
          reason: "upstream",
          status: 0,
          message: `Google's OAuth endpoint did not answer: ${String(cause)}`,
        }),
    });

  const tokenRequest = Effect.fnUntraced(function* (body: URLSearchParams) {
    body.set("client_id", config.clientId);
    body.set("client_secret", config.clientSecret);

    const response = yield* post(GOOGLE_TOKEN_ENDPOINT, body);

    if (!response.ok) return yield* failure(response.status, response.text);

    const decoded = Option.getOrNull(
      Schema.decodeUnknownOption(Schema.fromJsonString(TokenResponse))(response.text),
    );

    if (!decoded) {
      return yield* new GoogleOAuthError({
        reason: "malformed",
        status: response.status,
        message: "Google's token response did not have the documented shape.",
      });
    }

    const at = now();

    const identity = decoded.id_token
      ? readIdToken(decoded.id_token, { clientId: config.clientId, now: at })
      : null;

    // An id_token for another client, from another issuer or already expired must not pass as
    // "no identity": the caller would not know the mailbox it connected.
    if (decoded.id_token && identity === null) {
      return yield* new GoogleOAuthError({
        reason: "malformed",
        status: response.status,
        message: "Google's id_token failed the issuer, audience or expiry check.",
      });
    }

    return {
      accessToken: decoded.access_token,
      expiresAt: at + decoded.expires_in * 1000,
      refreshToken: decoded.refresh_token ?? null,
      refreshTokenExpiresAt:
        decoded.refresh_token_expires_in === undefined
          ? null
          : at + decoded.refresh_token_expires_in * 1000,
      grantedScopes: parseGrantedScopes(decoded.scope ?? ""),
      identity,
    } satisfies GoogleTokens;
  });

  return {
    authorizationUrl: (input) =>
      authorizationUrl({ ...input, clientId: config.clientId, redirectUri: config.redirectUri }),

    exchangeCode: ({ code, codeVerifier }) =>
      tokenRequest(
        new URLSearchParams({
          grant_type: "authorization_code",
          code,
          code_verifier: codeVerifier,
          redirect_uri: config.redirectUri,
        }),
      ),

    refresh: (refreshToken) =>
      tokenRequest(
        new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
      ),

    revoke: Effect.fnUntraced(function* (token: string) {
      const response = yield* post(GOOGLE_REVOCATION_ENDPOINT, new URLSearchParams({ token }));

      if (response.ok) return;

      const code = errorBody(response.text)?.error;

      // A token that is already revoked or expired is the end state we want.
      if (code === "invalid_token" || code === "invalid_grant") return;

      return yield* failure(response.status, response.text);
    }),
  };
}
