import chevronDown from "@carbon/icons/es/chevron--down/16.js";
import { pinKey } from "@comp/core/chat";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@comp/ui/components/dropdown-menu";
import { carbonIcon } from "@comp/ui/components/icon";
import type { TableSelection } from "@comp/ui/patterns/data-table/use-table-selection";
import { FloatingSelectionBar, SelectionBarButton } from "@comp/ui/patterns/floating-selection-bar";
import type { ReactNode } from "react";
import type { ChatDialog } from "../chat/chat-dialogs.tsx";
import { MenuIcon } from "../chat/chat-menu.tsx";
import type { ChatsApi } from "../chat/use-chats.ts";

const ChevronIcon = carbonIcon(chevronDown);

export interface ChatSelectionBarProps {
  readonly selection: TableSelection;
  readonly api: ChatsApi;
  /** Opens a dialog for the selection: a new folder for it, or deleting it. */
  readonly onRequest: (dialog: ChatDialog) => void;
  /** More items for the `…` menu, between Pin and Delete (sharing adds Copy links). */
  readonly moreItems?: ReactNode;
}

/**
 * What Overview does to the selected chats: file them in a folder, pin them, delete them. Each
 * is one change for the whole selection (one layout save, one delete transaction), and the
 * selection clears once it is made.
 */
export function ChatSelectionBar({ selection, api, onRequest, moreItems }: ChatSelectionBarProps) {
  const { ids } = selection;
  const allPinned = ids.every((id) => api.layout.pinned.includes(pinKey("chat", id)));

  return (
    <FloatingSelectionBar
      count={selection.count}
      onClear={selection.clear}
      label="Selected chats"
      placement="above"
    >
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <SelectionBarButton>
              Add to folder
              <ChevronIcon data-icon="inline-end" />
            </SelectionBarButton>
          }
        />
        <DropdownMenuContent side="top" align="center">
          {api.layout.folders.map((folder) => (
            <DropdownMenuItem
              key={folder.id}
              onClick={() => {
                api.moveChatsToFolder(ids, folder.id);
                selection.clear();
              }}
            >
              {folder.name}
            </DropdownMenuItem>
          ))}
          {api.layout.folders.length > 0 && <DropdownMenuSeparator />}
          <DropdownMenuItem onClick={() => onRequest({ kind: "new-folder-for", chatIds: ids })}>
            New folder…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <SelectionBarButton size="icon-sm" aria-label="More actions">
              <MenuIcon />
            </SelectionBarButton>
          }
        />
        <DropdownMenuContent side="top" align="end">
          <DropdownMenuItem
            disabled={allPinned}
            onClick={() => {
              api.pinChats(ids);
              selection.clear();
            }}
          >
            Pin
          </DropdownMenuItem>
          {moreItems}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onClick={() => onRequest({ kind: "delete-chats", chatIds: ids })}
          >
            Delete…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </FloatingSelectionBar>
  );
}
