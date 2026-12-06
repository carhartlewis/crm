/**
 * The MCP gateway's token check: OAuth access tokens through better-auth, agent tokens (ADR 0018)
 * through ours. `auth-adapter.ts` makes the Promise calls; this module decides.
 */
import { type AgentTokenClaims, isAgentToken } from "@comp/core/auth/agent-token";
import { WORKSPACE_CLAIM } from "@comp/core/auth/mcp";
import { isUsageOrigin } from "@comp/core/usage";
import { Clock, Effect, Option, Schema } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { AuthError } from "./errors.ts";
import {
  agentTokenFits,
  type McpPrincipal,
  type McpVerdict,
  type ProtectOptions,
} from "./mcp-principal.ts";

/** better-auth's check of an OAuth access token: its verified claims, or its own refusal. */
export type OAuthCheck =
  | { readonly verified: true; readonly claims: unknown }
  | { readonly verified: false; readonly response: Response };

/** What the guard calls out to. */
export interface McpGuardDeps {
  /** Signature, issuer, audience and expiry of an OAuth access token (`requireMcpAuth`). */
  readonly verifyOAuth: (request: Request) => Effect.Effect<OAuthCheck, AuthError>;
  /** An agent token's claims at `now`; `null` for a bad, expired or unconfigured token. */
  readonly agentClaims: (
    token: string,
    now: number,
  ) => Effect.Effect<AgentTokenClaims | null, AuthError>;
  readonly isMember: (workspaceId: string, userId: string) => Effect.Effect<boolean, StoreError>;
}

const decodeMcpClaims = Schema.decodeUnknownOption(
  Schema.Struct({ sub: Schema.NonEmptyString, [WORKSPACE_CLAIM]: Schema.NonEmptyString }),
);

const refused = (status: 401 | 403): McpVerdict => ({
  passed: false,
  response: Response.json({ error: "invalid_token" }, { status }),
});

/** A chat's caller, from the claims of a token the agent signed with the shared secret. */
export function agentPrincipal(claims: AgentTokenClaims): McpPrincipal {
  return {
    userId: claims.userId,
    workspaceId: claims.workspaceId,
    record: claims.record ?? null,
    agentOrigin: claims.origin,
    // Usage is filed under the origins it knows; a workflow chat is a chat.
    origin: claims.origin && isUsageOrigin(claims.origin) ? claims.origin : undefined,
    step: claims.step,
  };
}

/**
 * The guard: the request's bearer token, checked for the route's `options`. Membership is checked
 * on every agent token, so a removed member's token stops working at once.
 */
export const authorizeMcpWith = (deps: McpGuardDeps) =>
  Effect.fnUntraced(function* (request: Request, options: ProtectOptions = {}) {
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";

    if (!isAgentToken(token)) {
      // The step gateway takes step tokens only; it never starts an OAuth sign-in.
      if (options.steps) return refused(401);

      const checked = yield* deps.verifyOAuth(request);

      if (!checked.verified) return { passed: false, response: checked.response } as const;

      return Option.match(decodeMcpClaims(checked.claims), {
        // A token minted without a workspace (no consent reference) is not usable here.
        onNone: () => refused(403),
        onSome: (valid): McpVerdict => ({
          passed: true,
          principal: { userId: valid.sub, workspaceId: valid[WORKSPACE_CLAIM] },
        }),
      });
    }

    const claims = yield* deps.agentClaims(token, yield* Clock.currentTimeMillis);

    if (!claims || !(yield* deps.isMember(claims.workspaceId, claims.userId))) return refused(401);

    const principal = agentPrincipal(claims);

    if (!agentTokenFits(principal, options)) return refused(403);

    return { passed: true, principal } as const;
  });
