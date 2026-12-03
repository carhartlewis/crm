import add from "@carbon/icons/es/add/16.js";
import chevronRight from "@carbon/icons/es/chevron--right/16.js";
import folderIcon from "@carbon/icons/es/folder/16.js";
import pinGlyph from "@carbon/icons/es/pin/16.js";
import pinFilled from "@carbon/icons/es/pin--filled/16.js";
import { chatTitleError, folderNameError, parsePinKey, pinKey } from "@comp/core/chat";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@comp/ui/components/dropdown-menu";
import { carbonIcon } from "@comp/ui/components/icon";
import {
  SidebarGroupAction,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
} from "@comp/ui/components/sidebar";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useCallback, useState } from "react";
import { type Chat, updateChatMutation } from "../../lib/chats.ts";
import { haptic } from "../../lib/haptics.ts";
import { useShownPathname } from "../../lib/shown-path.ts";
import { ariaKeyShortcuts, pinnedChatShortcut } from "../../lib/shortcuts.ts";
import { folderOf, moveToFolder, pinAt, recentChats } from "../../lib/sidebar-layout.ts";
import { type ChatMenuRequest, MenuIcon } from "../chat/chat-menu.tsx";
import { NameDialog } from "../chat/name-dialog.tsx";
import { type ChatsApi, editLayoutAt, reorderPinnedAt, useChats } from "../chat/use-chats.ts";
import { NavSection } from "./nav-section.tsx";
import { chatDragDrop } from "./chat-drag.ts";
import { reorderable } from "./reorder.ts";

const AddIcon = carbonIcon(add);
const ChevronIcon = carbonIcon(chevronRight);
const FolderIcon = carbonIcon(folderIcon);
const PinIcon = carbonIcon(pinGlyph);
const PinnedIcon = carbonIcon(pinFilled);

type Dialog =
  | ChatMenuRequest
  | { readonly kind: "new-folder-empty" }
  | { readonly kind: "rename-folder"; readonly id: string; readonly name: string };

interface NavProps {
  readonly userId: string;
  readonly workspaceId: string;
}

/**
 * The chat part of the sidebar under the tabs (ADR 0018, ADR 0034, spec 4.2): Pinned chats,
 * Folders and Recents. Loaded as its own chunk with the synced chats.
 */
export default function ChatNav({ userId, workspaceId }: NavProps) {
  const api = useChats(workspaceId, userId);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const pathname = useShownPathname();

  const rowProps = { api, userId, workspaceId, pathname, onRequest: setDialog };

  // Drag a chat from Recents or a folder onto Pinned, a folder or a place in Recents, a haptic
  // tick per target. Edits read the current layout at the drop, so this callback stays stable.
  const dragRef = useCallback(
    (root: HTMLDivElement | null) =>
      chatDragDrop({
        onTargetChange: haptic,
        onDrop: (chatId, drop) => {
          editLayoutAt(workspaceId, userId, (layout) => {
            if (drop.kind === "pinned") {
              return {
                ...layout,
                pinned: pinAt(layout.pinned, pinKey("chat", chatId), drop.index),
              };
            }

            if (drop.kind === "folder") {
              return { ...layout, folders: moveToFolder(layout.folders, chatId, drop.id) };
            }

            // Into Recents at a place: out of any folder, and the shown order saved.
            return {
              ...layout,
              folders: moveToFolder(layout.folders, chatId, null),
              recent: [...drop.order],
            };
          });
        },
      })(root),
    [workspaceId, userId],
  );

  return (
    <div ref={dragRef}>
      <PinGroup {...rowProps} />
      <FoldersGroup {...rowProps} />
      <RecentsGroup {...rowProps} />
      {dialog && (
        <ChatDialogs
          dialog={dialog}
          api={api}
          workspaceId={workspaceId}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

interface RowProps extends NavProps {
  readonly api: ChatsApi;
  readonly pathname: string;
  readonly onRequest: (dialog: Dialog) => void;
}

/**
 * Pinned chats, in the user's pinned order: drag to reorder, a haptic tick per slot; ⌥7–⌥9 open
 * the first three. Chats dragged from Recents or a folder drop between its rows, and with none
 * pinned yet its label still takes the first one.
 */
function PinGroup({ api, userId, workspaceId, pathname, onRequest }: RowProps) {
  // Pins whose chat is gone (deleted, or not synced yet) are skipped, not shown empty.
  const visible = api.layout.pinned.flatMap((key, index) => {
    const entry = parsePinKey(key);

    return entry?.kind === "chat" && api.chatById(entry.id) ? [{ key, index, id: entry.id }] : [];
  });

  // Rows carry their place in the whole order (`data-pin-index`), so the drop maps the shown
  // slots back to it; the save reads the current row itself, so this callback stays stable.
  const listRef = useCallback(
    (list: HTMLUListElement | null) =>
      reorderable({
        onSlotChange: haptic,
        onCommit: (from, to) => {
          const rows = list ? [...list.querySelectorAll<HTMLElement>("[data-pin-index]")] : [];
          const source = Number(rows[from]?.dataset["pinIndex"]);
          const target = Number(rows[to]?.dataset["pinIndex"]);

          if (Number.isInteger(source) && Number.isInteger(target)) {
            reorderPinnedAt(workspaceId, userId, source, target);
          }
        },
      })(list),
    [workspaceId, userId],
  );

  return (
    <NavSection userId={userId} section="pinned-chats" label="Pinned chats">
      {/* Chats dropped between its rows are pinned there (chat-drag.ts). */}
      <SidebarMenu ref={listRef} aria-label="Pinned chats" data-drop-pinned>
        {visible.map(({ key, index: pinIndex, id }, index) => {
          const chat = api.chatById(id);

          return chat ? (
            <ChatRow
              key={key}
              chat={chat}
              shortcutIndex={index}
              pinIndex={pinIndex}
              api={api}
              userId={userId}
              workspaceId={workspaceId}
              pathname={pathname}
              onRequest={onRequest}
            />
          ) : null;
        })}
      </SidebarMenu>
    </NavSection>
  );
}

function FoldersGroup({ api, userId, workspaceId, pathname, onRequest }: RowProps) {
  const pinned = new Set(api.layout.pinned);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());

  if (api.layout.folders.length === 0) return null;

  const toggle = (id: string) =>
    setClosed((current) => {
      const next = new Set(current);

      if (!next.delete(id)) next.add(id);

      return next;
    });

  return (
    <NavSection
      userId={userId}
      section="folders"
      label="Folders"
      action={
        <SidebarGroupAction
          aria-label="New folder"
          onClick={() => onRequest({ kind: "new-folder-empty" })}
        >
          <AddIcon />
        </SidebarGroupAction>
      }
    >
      <SidebarMenu aria-label="Folders">
        {api.layout.folders.map((folder) => {
          const open = !closed.has(folder.id);

          // A pinned chat shows once, in Pinned.
          const chats = folder.chatIds.flatMap((id) =>
            pinned.has(pinKey("chat", id)) ? [] : (api.chatById(id) ?? []),
          );

          return (
            <SidebarMenuItem key={folder.id} data-drop-folder={folder.id}>
              <SidebarMenuButton aria-expanded={open} onClick={() => toggle(folder.id)}>
                <FolderIcon />
                <span>{folder.name}</span>
                <ChevronIcon
                  data-open={open || undefined}
                  className="ml-auto transition-transform data-open:rotate-90"
                />
              </SidebarMenuButton>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <SidebarMenuAction showOnHover aria-label={`${folder.name} options`}>
                      <MenuIcon />
                    </SidebarMenuAction>
                  }
                />
                <DropdownMenuContent align="start">
                  <DropdownMenuItem
                    onClick={() =>
                      onRequest({ kind: "rename-folder", id: folder.id, name: folder.name })
                    }
                  >
                    Rename…
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => api.removeFolder(folder.id)}
                  >
                    Delete folder
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {open && chats.length > 0 && (
                <SidebarMenuSub>
                  {chats.map((chat) => (
                    <ChatRow
                      key={chat.id}
                      chat={chat}
                      api={api}
                      userId={userId}
                      workspaceId={workspaceId}
                      pathname={pathname}
                      onRequest={onRequest}
                    />
                  ))}
                </SidebarMenuSub>
              )}
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </NavSection>
  );
}

function RecentsGroup({ api, userId, workspaceId, pathname, onRequest }: RowProps) {
  const recents = recentChats(api.chats, api.layout, userId);

  if (recents.length === 0) return null;

  return (
    <NavSection userId={userId} section="recents" label="Recents">
      {/* Drag to reorder; the order saves on the synced sidebar row (chat-drag.ts). */}
      <SidebarMenu aria-label="Recents" data-drop-recents>
        {recents.map((chat) => (
          <ChatRow
            key={chat.id}
            chat={chat}
            api={api}
            userId={userId}
            workspaceId={workspaceId}
            pathname={pathname}
            onRequest={onRequest}
          />
        ))}
      </SidebarMenu>
    </NavSection>
  );
}

interface ChatRowProps extends RowProps {
  readonly chat: Chat;
  readonly shortcutIndex?: number;
  /** Its place in the Pinned order, when it is a pinned row (drag to reorder). */
  readonly pinIndex?: number;
}

/** A chat in the sidebar. Hovering preloads its route, so its history is fetched before the click. */
function ChatRow({ chat, shortcutIndex, pinIndex, ...props }: ChatRowProps) {
  const shortcut = shortcutIndex === undefined ? undefined : pinnedChatShortcut(shortcutIndex);
  const key = pinKey("chat", chat.id);
  const pinned = props.api.layout.pinned.includes(key);
  // An unpinned chat drags onto Pinned, a folder or Recents (chat-drag.ts); a pinned one reorders.
  const draggable = pinIndex === undefined;

  return (
    <SidebarMenuItem
      data-reorder-item={draggable ? undefined : true}
      data-pin-index={pinIndex}
      data-drag-chat={draggable ? chat.id : undefined}
      data-chat-folder={
        draggable ? (folderOf(props.api.layout.folders, chat.id)?.id ?? "") : undefined
      }
    >
      <SidebarMenuButton
        isActive={props.pathname === `/chats/${chat.id}`}
        aria-keyshortcuts={shortcut ? ariaKeyShortcuts(shortcut) : undefined}
        render={
          <Link
            to="/chats/$chatId"
            params={{ chatId: chat.id }}
            draggable={false}
            viewTransition={false}
          />
        }
      >
        {/* One line: the hover icons take the end of the row, so the hotkey isn't shown here. */}
        <span className="min-w-0 flex-1 truncate">{chat.title}</span>
      </SidebarMenuButton>
      {/* Pin or unpin on hover; the chat's other actions are in its page header. */}
      <SidebarMenuAction
        showOnHover
        aria-label={pinned ? `Unpin ${chat.title}` : `Pin ${chat.title}`}
        onClick={() => props.api.togglePin(key)}
      >
        {pinned ? <PinnedIcon /> : <PinIcon />}
      </SidebarMenuAction>
    </SidebarMenuItem>
  );
}

/** The name dialogs the sidebar opens: rename a chat or a folder; make a folder. */
function ChatDialogs({
  dialog,
  api,
  workspaceId,
  onClose,
}: {
  dialog: Dialog;
  api: ChatsApi;
  workspaceId: string;
  onClose: () => void;
}) {
  const updateChat = useMutation(updateChatMutation);
  const common = { onClose };

  switch (dialog.kind) {
    case "rename":
      return (
        <NameDialog
          {...common}
          title="Rename chat"
          label="Title"
          action="Rename"
          initial={dialog.chat.title}
          validate={chatTitleError}
          onSave={(title) => updateChat.mutateAsync({ workspaceId, id: dialog.chat.id, title })}
        />
      );
    case "new-folder":
    case "new-folder-empty":
      return (
        <NameDialog
          {...common}
          title="New folder"
          description="Folders are yours: teammates don't see them."
          label="Name"
          action="Create folder"
          validate={folderNameError}
          onSave={async (name) => {
            api.addFolder(name, dialog.kind === "new-folder" ? dialog.chat.id : undefined);
          }}
        />
      );
    case "rename-folder":
      return (
        <NameDialog
          {...common}
          title="Rename folder"
          label="Name"
          action="Rename"
          initial={dialog.name}
          validate={folderNameError}
          onSave={async (name) => api.renameFolder(dialog.id, name)}
        />
      );
    default:
      return null;
  }
}
