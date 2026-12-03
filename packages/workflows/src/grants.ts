import type { ToolGrant } from "./definition.ts";
import type { RunnerGrant } from "./runner/constants.ts";

/**
 * Tool grants: what a step's code may call. The gateway checks each call with `grantFor`, so the
 * engine, the runner and the gateway apply the same rule.
 */

/** One call as the gateway sees it. */
export interface GrantedCall {
  /** A `comp__` tool without its prefix, or a connected app's tool. */
  readonly tool: string;
  /** Set for a connected app's tool. */
  readonly connectionId?: string | undefined;
  /** The tool's `readOnlyHint`. */
  readonly readOnly: boolean;
}

export type GrantDecision = "allowed" | "not_granted" | "read_only_grant";

/**
 * Whether the grants allow the call. A `comp__` tool needs a comp grant with its name. A connected
 * app's tool needs a grant for that connection; a `read` grant allows only read-only tools.
 */
export function grantFor(grants: readonly ToolGrant[], call: GrantedCall): GrantDecision {
  if (call.connectionId === undefined)
    return grants.some((grant) => grant.kind === "comp" && grant.tool === call.tool)
      ? "allowed"
      : "not_granted";

  const grant = grants.find(
    (entry) => entry.kind === "app" && entry.connectionId === call.connectionId,
  );

  if (!grant || grant.kind !== "app") return "not_granted";

  return grant.access === "write" || call.readOnly ? "allowed" : "read_only_grant";
}

/** True when any grant may write: a write comp tool or an app grant with write access. */
export function grantsCanWrite(
  grants: readonly ToolGrant[],
  isReadOnlyTool: (tool: string) => boolean,
): boolean {
  return grants.some((grant) =>
    grant.kind === "comp" ? !isReadOnlyTool(grant.tool) : grant.access === "write",
  );
}

/**
 * The grants as the runner reads them: each comp grant carries `write` from the tool's annotation,
 * so the runner retries writes safely and never retries reads. A tool the gateway does not know is
 * treated as a write.
 */
export function runnerGrants(
  grants: readonly ToolGrant[],
  isReadOnlyTool: (tool: string) => boolean,
): RunnerGrant[] {
  return grants.map((grant) =>
    grant.kind === "comp"
      ? { kind: "comp", tool: grant.tool, write: !isReadOnlyTool(grant.tool) }
      : { kind: "app", connectionId: grant.connectionId, access: grant.access },
  );
}
