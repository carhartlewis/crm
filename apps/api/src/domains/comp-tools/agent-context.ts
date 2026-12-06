import { Effect } from "effect";
import type {
  CompDirectoryService,
  DirectoryMember,
  DirectoryWorkspace,
} from "./comp-directory.ts";

/**
 * Who the agent works for in a turn: the member and their workspace. The agent puts it in its
 * instructions, so "we" and "our" mean the workspace from the first message, before research of a
 * new workspace has saved any memory.
 */
export interface AgentContext {
  readonly workspace: DirectoryWorkspace;
  readonly member: DirectoryMember;
}

/** The caller's member row and workspace; null when they are not a member of it. */
export const agentContext = Effect.fnUntraced(function* (
  directory: Pick<CompDirectoryService, "members" | "workspace">,
  caller: { readonly userId: string; readonly workspaceId: string },
) {
  const [workspace, members] = yield* Effect.all(
    [directory.workspace(caller.workspaceId), directory.members(caller.workspaceId)],
    { concurrency: 2 },
  );

  const member = members.find((row) => row.id === caller.userId);

  return workspace && member ? { workspace, member } : null;
});
