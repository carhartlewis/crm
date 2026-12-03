import type { Problem, WorkflowDefinition } from "@comp/workflows/definition";
import type { GrantableConnection, MemberRole } from "./workflow-admin-store.ts";

/**
 * App grants at publish (spec 9.1.4, 10). A step reaches an app only through a workspace vendor
 * connection, named by its `cnx_` id: personal connections are not grantable, a slug the phase 2
 * migration could not map is refused, and a write grant needs an owner or admin to publish.
 */
export interface GrantCheck {
  readonly problems: readonly Problem[];
  /** The key of the first connection a step may write through; null when every grant reads. */
  readonly writes: string | null;
}

export function checkGrants(
  definition: WorkflowDefinition,
  connections: readonly GrantableConnection[],
): GrantCheck {
  const byId = new Map(connections.map((connection) => [connection.id, connection]));
  const problems: Problem[] = [];
  let writes: string | null = null;

  for (const [nodeIndex, node] of definition.nodes.entries()) {
    for (const [toolIndex, grant] of node.tools.entries()) {
      if (grant.kind !== "app") continue;

      const path = `nodes[${nodeIndex}].tools[${toolIndex}]`;
      const connection = byId.get(grant.connectionId);

      if (!connection) {
        problems.push({
          path,
          message: `"${node.name}" uses ${grant.connectionId}, which is not a connection of this workspace. Choose one of the workspace's connections.`,
        });
        continue;
      }

      if (connection.userId !== null) {
        problems.push({
          path,
          message: `"${node.name}" uses a personal connection (${connection.key}). Steps can use only workspace connections.`,
        });
        continue;
      }

      if (grant.access === "write") writes ??= connection.key;
    }
  }

  return { problems, writes };
}

export const canPublishWrites = (role: MemberRole) => role === "owner" || role === "admin";
