import chevronDown from "@carbon/icons/es/chevron--down/16.js";
import linkIcon from "@carbon/icons/es/link/16.js";
import locked from "@carbon/icons/es/locked/16.js";
import { Badge } from "@comp/ui/components/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@comp/ui/components/dropdown-menu";
import { carbonIcon } from "@comp/ui/components/icon";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { chatLink, isShared, stillPrivate } from "../../lib/chat-link.ts";
import { type Chat, shareChatsMutation } from "../../lib/chats.ts";
import { copyLinks } from "../../lib/clipboard.ts";

export const LinkIcon = carbonIcon(linkIcon);
const LockIcon = carbonIcon(locked);
const ChevronIcon = carbonIcon(chevronDown);

/** What each visibility means, in the chip's menu (ADR 0066). */
export const VISIBILITY = {
  private: { label: "Private", detail: "Only you can see it" },
  shared: { label: "Shared by link", detail: "Workspace members with the link can read it" },
} as const;

/**
 * Sharing the user's own chats (ADR 0066): turn it on or off, and copy links. Copy link also
 * shares the private chats, and counts as copied only once they are shared, so a link it reports
 * copied opens for whoever gets it.
 */
export function useShareChats(workspaceId: string) {
  const share = useMutation(shareChatsMutation);

  const setShared = (chats: readonly Chat[], shared: boolean) =>
    share.mutate(
      { workspaceId, ids: chats.map((chat) => chat.id), shared },
      { onError: (error) => toast.error(error.message) },
    );

  /** Resolves whether the links were copied and open: false keeps a selection to try again. */
  const copy = (chats: readonly Chat[]) => {
    const ids = stillPrivate(chats);

    // The copy starts at once and reports once sharing settles; a refused share rolls back.
    const opens =
      ids.length > 0
        ? share.mutateAsync({ workspaceId, ids, shared: true }).then(
            () => true,
            () => false,
          )
        : Promise.resolve(true);

    return copyLinks(
      chats.map((chat) => chatLink(window.location.origin, chat.id, workspaceId)),
      { opens },
    );
  };

  return { setShared, copyLinks: copy, pending: share.isPending };
}

/**
 * A chat row's visibility chip on Overview: Private or Shared, with a menu to change it or copy
 * the link. Only the starter sees it, as only they can share.
 */
export function ShareChip({ chat, workspaceId }: { chat: Chat; workspaceId: string }) {
  const actions = useShareChats(workspaceId);
  const shared = isShared(chat);
  const Icon = shared ? LinkIcon : LockIcon;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label={`${chat.title}: ${shared ? "shared by link" : "private"}. Change`}
            className="flex h-7 shrink-0 items-center gap-1 rounded-full px-2 text-xs text-muted-foreground transition-colors hover:bg-background hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-expanded:bg-background aria-expanded:text-foreground"
          >
            <Icon />
            {shared ? "Shared" : "Private"}
            <ChevronIcon />
          </button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={shared ? "shared" : "private"}
          onValueChange={(value) => {
            if ((value === "shared") !== shared) actions.setShared([chat], value === "shared");
          }}
        >
          {(["private", "shared"] as const).map((value) => (
            <DropdownMenuRadioItem key={value} value={value}>
              {value === "shared" ? <LinkIcon /> : <LockIcon />}
              <span className="flex flex-col">
                <span>{VISIBILITY[value].label}</span>
                <span className="text-xs text-muted-foreground">{VISIBILITY[value].detail}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => void actions.copyLinks([chat])}>
          <LinkIcon />
          Copy link
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The chat page's mark for its starter while the chat is shared by link. */
export function SharedBadge() {
  return (
    <Badge variant="secondary" title={VISIBILITY.shared.detail}>
      <LinkIcon data-icon="inline-start" />
      Shared
    </Badge>
  );
}

/** The chat page's mark for a reader: whose chat it is, and that they can only read it. */
export function ReadOnlyLabel({ starterName }: { starterName: string | null }) {
  return (
    <span className="truncate text-xs text-muted-foreground">
      {starterName ? `Shared by ${starterName} · Read only` : "Shared · Read only"}
    </span>
  );
}
