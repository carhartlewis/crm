import { useWorkspaces, useWorkspaceMembers } from "../../lib/workspace-directory.ts";
import { Avatar, AvatarFallback, AvatarGroup, AvatarImage } from "@comp/ui/components/avatar";
import { Kbd, KbdGroup } from "@comp/ui/components/kbd";
import { Separator } from "@comp/ui/components/separator";
import { initials } from "../../lib/initials.ts";
import type { Page } from "../../lib/pages.ts";
import { shortcutKeys, type Shortcut } from "../../lib/shortcuts.ts";

export interface PeekContentProps {
  readonly page: Page;
  readonly shortcut: Shortcut | undefined;
  readonly userId: string;
  readonly workspaceId: string;
}

/**
 * What a pinned page holds, at a glance. Its own chunk, warmed with the workspace data on hover
 * (see NavLink), so it opens with everything in place. Record counts join this once records
 * sync to the client.
 */
export default function PeekContent({ page, shortcut, workspaceId }: PeekContentProps) {
  const workspace = useWorkspaces(workspaceId).find((row) => row.id === workspaceId);
  const members = useWorkspaceMembers(workspaceId);
  const PageIcon = page.icon;

  return (
    <>
      <div className="flex items-center gap-2">
        <PageIcon className="text-muted-foreground" />
        <span className="font-medium">{page.label}</span>
        {shortcut && (
          <KbdGroup className="ml-auto">
            {shortcutKeys(shortcut).map((key) => (
              <Kbd key={key}>{key}</Kbd>
            ))}
          </KbdGroup>
        )}
      </div>
      <p className="text-muted-foreground">{page.description}</p>
      <Separator />
      <div className="flex items-center gap-2">
        <AvatarGroup>
          {members.slice(0, 4).map((member) => (
            <Avatar key={member.id} size="sm">
              {member.user.image && <AvatarImage src={member.user.image} alt="" />}
              <AvatarFallback>{initials(member.user.name)}</AvatarFallback>
            </Avatar>
          ))}
        </AvatarGroup>
        <span className="ml-auto text-xs text-muted-foreground">
          {`${workspace?.name ?? ""} · ${members.length} ${members.length === 1 ? "member" : "members"}`}
        </span>
      </div>
    </>
  );
}
