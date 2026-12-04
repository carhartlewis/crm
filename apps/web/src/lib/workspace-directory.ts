import {
  DIRECTORY_MEMBERS_SYNC_PATH,
  DIRECTORY_USERS_SYNC_PATH,
  WORKSPACE_DIRECTORY_SYNC_PATH,
} from "@comp/core/api";
import { eq, useLiveQuery } from "@tanstack/react-db";
import { personImage } from "./compliance/person-image.ts";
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

/** A workspace member as owner chips, pickers and avatars show them. */
export interface Member {
  readonly id: string;
  readonly name: string;
  readonly image: string | null;
}

/**
 * The workspace's members and the one lookup from a person to their picture (`personImage`), for
 * tables, sheets, chips and ⌘K alike, so every person mark resolves its avatar the same way.
 */
export function useMemberDirectory(workspaceId: string) {
  const rows = useWorkspaceMembers(workspaceId);

  const members: readonly Member[] = rows.map((member) => ({
    id: member.userId,
    name: member.user.name,
    image: member.user.image ?? null,
  }));

  const memberOf = (id: string | null | undefined) =>
    id ? (members.find((member) => member.id === id) ?? null) : null;

  /** A person's picture for chips and ⌘K: their member account's, or null for initials. */
  const imageOf = (person: { readonly user_id: string | null }) => personImage(person, memberOf);

  return { rows, members, memberOf, imageOf };
}
