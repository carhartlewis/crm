/** Who calls the MCP gateway, and which routes an agent token may reach. */
import type { AgentTokenOrigin, StepScope } from "@comp/core/auth/agent-token";
import type { UsageOrigin } from "@comp/core/usage";

/** The caller of the MCP gateway, from a verified access token. */
export interface McpPrincipal {
  readonly userId: string;
  readonly workspaceId: string;
  /** From an agent token: what runs the turn and its record, for usage (ADR 0027). */
  readonly origin?: UsageOrigin;
  readonly record?: { readonly kind: string; readonly id: string } | null;
  /** An agent token's own origin (`workflow` for an agent step's session); none for OAuth. */
  readonly agentOrigin?: AgentTokenOrigin;
  /** A step token's step (spec 5.2). Only routes that ask for step tokens get one. */
  readonly step?: StepScope;
}

/** What a guarded route accepts besides chat and OAuth tokens. */
export interface ProtectOptions {
  /** Only step tokens (the step gateway); every other route refuses them. */
  readonly steps?: boolean;
  /**
   * Only workflow editor tokens (origin `workflow-editor`, the editor's own routes); every other
   * route refuses them, so an editor token can never call the gateway's tools.
   */
  readonly editor?: boolean;
}

/**
 * The guard's answer for one request: the verified caller, or the refusal to send back as is
 * (401 with the RFC 9728 sign-in challenge, or a 401/403 `invalid_token`).
 */
export type McpVerdict =
  | { readonly passed: true; readonly principal: McpPrincipal }
  | { readonly passed: false; readonly response: Response };

/**
 * Whether an agent token may reach a route: a step token reaches only the step gateway, an
 * editor token only the editor routes, and those routes take no other agent token.
 */
export function agentTokenFits(
  principal: Pick<McpPrincipal, "step" | "agentOrigin">,
  options: ProtectOptions,
): boolean {
  if (Boolean(principal.step) !== Boolean(options.steps)) return false;

  return (principal.agentOrigin === "workflow-editor") === Boolean(options.editor);
}
