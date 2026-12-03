import {
  DIRECTORY_MEMBERS_SYNC_PATH,
  DIRECTORY_USERS_SYNC_PATH,
  WORKSPACE_DIRECTORY_SYNC_PATH,
} from "@comp/core/api";
import { eq, useLiveQuery } from "@tanstack/react-db";
import { readOnly } from "./read-only-collection.ts";

type Workspace = { id: string; name: string; website: string; logo: string | null };

type Membership = { id: string; userId: string; role: string };

type Profile = { id: string; name: string; image: string | null };

export const directoryCollection = readOnly<Workspace>(
  "workspace-directory",
  WORKSPACE_DIRECTORY_SYNC_PATH,
);

const memberCollection = readOnly<Membership>("directory-members", DIRECTORY_MEMBERS_SYNC_PATH);
const userCollection = readOnly<Profile>("directory-users", DIRECTORY_USERS_SYNC_PATH);

export function preloadDirectory(workspaceId: string) {
  return Promise.all([
    directoryCollection(workspaceId).preload(),
    memberCollection(workspaceId).preload(),
    userCollection(workspaceId).preload(),
  ]);
}

export function useWorkspaces(workspaceId: string) {
  const collection = directoryCollection(workspaceId);

  return (
    useLiveQuery({
      queryKey: ["workspace-directory", workspaceId],
      query: (q) =>
        q.from({ workspace: collection }).orderBy(({ workspace }) => workspace.name, "asc"),
    }).data ?? []
  );
}

export function useWorkspaceMembers(workspaceId: string) {
  return (
    useLiveQuery({
      query: (q) =>
        q
          .from({ member: memberCollection(workspaceId) })
          .innerJoin({ user: userCollection(workspaceId) }, ({ member, user }) =>
            eq(member.userId, user.id),
          )
          .select(({ member, user }) => ({
            id: member.id,
            userId: member.userId,
            role: member.role,
            user: { name: user.name, image: user.image },
          })),
    }).data ?? []
  );
}
