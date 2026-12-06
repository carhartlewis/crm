/** better-auth's Promise APIs, and the gateway's token checks, as effects (ADR 0062). */
import { requireMcpAuth } from "@better-auth/mcp";
import type { Auth as BetterAuth } from "@comp/core/auth";
import { type AgentTokenClaims, verifyAgentToken } from "@comp/core/auth/agent-token";
import { registerAgentClient } from "@comp/core/auth/mcp";
import { Effect, Option, Schema } from "effect";
import type { HandoffDeps } from "./desktop-handoff.ts";
import { AuthError } from "./errors.ts";
import type { OAuthCheck } from "./mcp-guard.ts";

const decodeRedirect = Schema.decodeUnknownPromise(Schema.Struct({ url: Schema.String }));

const call = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new AuthError({ cause }) });

/** Registers the agent's OAuth client for the gateway, once per start. */
export const registerAgent = (
  auth: BetterAuth,
  options: { readonly resource: string; readonly agentCallbackPrefix: string },
) => call(async () => registerAgentClient((await auth.$context).adapter, options));

/** A member's Google access token, refreshed by better-auth when it has expired. */
export const googleTokensWith = (auth: BetterAuth) => (userId: string, accountId: string) =>
  call(
    (): Promise<{ accessToken: string; idToken?: string | undefined }> =>
      auth.api.getAccessToken({ body: { userId, accountId } }),
  );

/** better-auth's Web handler for `/api/auth/*` and its `/.well-known/*` discovery documents. */
export const handleRequest = (auth: BetterAuth, request: Request) =>
  call(() => auth.handler(request));

/** better-auth's session for the request's cookie, or `null` when signed out. */
export const readSession = (auth: BetterAuth, headers: Headers) =>
  call(() => auth.api.getSession({ headers }));

/** The better-auth calls the desktop handoff makes. */
export const handoffAuth = (
  auth: BetterAuth,
): Pick<HandoffDeps, "startGoogle" | "session" | "signOut"> => ({
  startGoogle: (callbackURL) =>
    call(async () => {
      const response = await auth.api.signInSocial({
        // Errors return to the same callback, so the app hears about them immediately.
        body: { provider: "google", callbackURL, errorCallbackURL: callbackURL },
        asResponse: true,
      });

      const { url } = await decodeRedirect(await response.json());

      return { url, cookies: response.headers.getSetCookie() };
    }),
  session: (headers) =>
    call(async () => {
      const result = await auth.api.getSession({ headers });

      return result
        ? { userId: result.user.id, createdAt: new Date(result.session.createdAt) }
        : null;
    }),
  signOut: (headers) =>
    call(async () =>
      (await auth.api.signOut({ headers, asResponse: true })).headers.getSetCookie(),
    ),
});

/** An agent token's claims at `now`; `null` without the shared secret (ADR 0018). */
export const agentClaimsWith =
  (secret: Option.Option<string>) =>
  (token: string, now: number): Effect.Effect<AgentTokenClaims | null, AuthError> =>
    Option.match(secret, {
      onNone: () => Effect.succeed(null),
      onSome: (value) => call(() => verifyAgentToken(value, token, now)),
    });

/**
 * better-auth's check of an OAuth access token for the gateway (signature, issuer, audience,
 * expiry): the verified claims, or its refusal, such as the 401 with the RFC 9728 challenge.
 */
export const oauthCheckWith = (auth: BetterAuth, gateway: string) => {
  // `requireMcpAuth` hands the claims to a handler; its answer is only a marker for them here.
  const verified = new WeakMap<Response, unknown>();

  const verify = requireMcpAuth(
    auth,
    (_request, claims) => {
      const marker = new Response(null);

      verified.set(marker, claims);

      return marker;
    },
    { resource: gateway },
  );

  return (request: Request) =>
    call(async (): Promise<OAuthCheck> => {
      const response = await verify(request);

      return verified.has(response)
        ? { verified: true, claims: verified.get(response) }
        : { verified: false, response };
    });
};
