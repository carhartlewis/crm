import overflowMenuHorizontal from "@carbon/icons/es/overflow-menu--horizontal/16.js";
import { pinKey } from "@comp/core/chat";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@comp/ui/components/dropdown-menu";
import { carbonIcon } from "@comp/ui/components/icon";
import type { ReactElement } from "react";
import { isShared } from "../../lib/chat-link.ts";
import type { Chat } from "../../lib/chats.ts";
import { folderOf } from "../../lib/sidebar-layout.ts";
import { useShareChats } from "./share-menu.tsx";
import type { ChatsApi } from "./use-chats.ts";

export const MenuIcon = carbonIcon(overflowMenuHorizontal);

/**
 * What the menu asks its owner to open: dialogs live outside the menu so it can close first
 * (ChatDialogs renders them).
 */
export type ChatMenuRequest =
  | { readonly kind: "rename"; readonly chat: Chat }
  | { readonly kind: "new-folder"; readonly chat: Chat }
  | { readonly kind: "delete"; readonly chat: Chat };

export interface ChatMenuProps {
  readonly chat: Chat;
  readonly api: ChatsApi;
  readonly userId: string;
  readonly workspaceId: string;
  readonly trigger: ReactElement;
  readonly onRequest: (request: ChatMenuRequest) => void;
}

/**
 * A chat's `…` menu: pin, folder, rename, share, delete (ADR 0018 says who may do what; ADR 0066
 * lets the starter share by link). Delete asks first, in a dialog its owner opens.
 */
export function ChatMenu({ chat, api, userId, workspaceId, trigger, onRequest }: ChatMenuProps) {
  const pinned = api.layout.pinned.includes(pinKey("chat", chat.id));
  const folder = folderOf(api.layout.folders, chat.id);
  const mine = chat.created_by_id === userId;
  const share = useShareChats(workspaceId);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={trigger} />
      <DropdownMenuContent align="start">
        <DropdownMenuItem onClick={() => api.togglePin(pinKey("chat", chat.id))}>
          {pinned ? "Unpin" : "Pin"}
        </DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Move to folder</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {api.layout.folders.map((item) => (
              <DropdownMenuItem
                key={item.id}
                disabled={item.id === folder?.id}
                onClick={() => api.moveToFolder(chat.id, item.id)}
              >
                {item.name}
              </DropdownMenuItem>
            ))}
            {api.layout.folders.length > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem onClick={() => onRequest({ kind: "new-folder", chat })}>
              New folder…
            </DropdownMenuItem>
            {folder && (
              <DropdownMenuItem onClick={() => api.moveToFolder(chat.id, null)}>
                Remove from folder
              </DropdownMenuItem>
            )}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem onClick={() => onRequest({ kind: "rename", chat })}>
          Rename…
        </DropdownMenuItem>
        {mine && (
          <>
            <DropdownMenuItem onClick={() => void share.copyLinks([chat])}>
              Copy link
            </DropdownMenuItem>
            {isShared(chat) && (
              <DropdownMenuItem onClick={() => share.setShared([chat], false)}>
                Stop sharing
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => onRequest({ kind: "delete", chat })}
            >
              Delete…
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
