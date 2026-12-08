import {
  decodeStoredLayout,
  type Folder,
  type PinKey,
  pinKey,
  type SidebarLayout,
} from "@comp/core/chat";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { useMountEffect } from "@comp/ui/hooks/use-mount-effect";
import { useLiveQuery } from "@tanstack/react-db";
import { useState } from "react";
import { toast } from "sonner";
import { readChatSnapshot, writeChatSnapshot } from "../../lib/chat-snapshot.ts";
import {
  type Chat,
  chatsCollection,
  saveLayout,
  type SidebarRow,
  sidebarCollection,
} from "../../lib/chats.ts";
import {
  hasStoredOrder,
  moveItem,
  normalizeOrder,
  readPinnedOrder,
  usePinnedOrder,
  writePinnedOrder,
} from "../../lib/pinned-order.ts";
import {
  addFolder,
  forgetChats,
  moveAllToFolder,
  moveToFolder,
  pinAll,
  removeFolder,
  renameFolder,
  togglePin,
  withStoredRow,
} from "../../lib/sidebar-layout.ts";

/**
 * The layout a row holds, with every page still pinned (pages can't be unpinned) and only the
 * pins the sidebar shows.
 */
function layoutOf(row: SidebarRow | undefined, fallback: readonly PinKey[]): SidebarLayout {
  if (!row) return { pinned: fallback, folders: [], recent: [] };

  const stored = decodeStoredLayout(row);

  return { pinned: normalizeOrder(stored.pinned), folders: stored.folders, recent: stored.recent };
}

/**
 * Edits the sidebar layout, reading the current row and order at the moment of the edit: drag
 * handlers stay the same function across renders. Before the row has synced, the edit waits for
 * it (`withStoredRow`): saved from an empty layout, it would replace the stored folders and Recents.
 */
export function editLayoutAt(
  workspaceId: string,
  userId: string,
  edit: (layout: SidebarLayout) => SidebarLayout,
) {
  const collection = sidebarCollection(workspaceId);

  withStoredRow(collection, (row) => {
    const layout = layoutOf(row, readPinnedOrder(userId));
    const next = edit(layout);

    writePinnedOrder(userId, next.pinned);
    saveLayout(collection, row, { workspaceId, userId }, next).catch((error: Error) => {
      writePinnedOrder(userId, layout.pinned);
      toast.error(error.message);
    });
  }).catch((error: Error) => toast.error(error.message));
}

/** Moves a pinned item (a reorder drag). */
export function reorderPinnedAt(workspaceId: string, userId: string, from: number, to: number) {
  editLayoutAt(workspaceId, userId, (layout) => ({
    ...layout,
    pinned: moveItem(layout.pinned, from, to),
  }));
}

/**
 * The synced chats and sidebar row of one workspace, plus the edits the sidebar makes
 * (ADR 0018). Every edit shows at once and saves the whole row.
 */
export function useChats(workspaceId: string, userId: string) {
  // Read once per mount: callers remount (`key`) for another workspace.
  const chats = useLiveQuery(() => chatsCollection(workspaceId));
  const rows = useLiveQuery(() => sidebarCollection(workspaceId));
  // Until each sync is ready, draw the device's last copy: the sidebar shows in the first frame.
  const [snapshot] = useState(() => readChatSnapshot(userId, workspaceId));
  const chatRows = chats.isReady ? (chats.data ?? []) : snapshot.chats;

  // The device's copy of the order: ⌥1–⌥9 and the shell read it before this chunk loads.
  const stored = usePinnedOrder(userId);
  const row = rows.data?.[0];

  const layout =
    rows.isReady || row
      ? layoutOf(row, stored)
      : { pinned: stored, folders: snapshot.folders, recent: snapshot.recent };

  // The synced row is the source: mirror its pinned order into the device's copy as it changes
  // (another device, another tab). The first load also copies an order saved on this device
  // before the row existed.
  useMountEffect(() => {
    const collection = sidebarCollection(workspaceId);

    const mirror = () => {
      const current = [...collection.values()][0];

      if (current) writePinnedOrder(userId, layoutOf(current, []).pinned);
      else if (collection.isReady() && hasStoredOrder(userId)) {
        void saveLayout(
          collection,
          undefined,
          { workspaceId, userId },
          { pinned: readPinnedOrder(userId), folders: [], recent: [] },
        ).catch(() => undefined);
      }
    };

    // Keeps the device's copy current once both syncs are ready.
    const save = () => {
      if (!chatsCollection(workspaceId).isReady() || !collection.isReady()) return;

      const current = [...collection.values()][0];

      writeChatSnapshot(userId, workspaceId, {
        chats: [...chatsCollection(workspaceId).values()],
        folders: current ? decodeStoredLayout(current).folders : [],
        recent: current ? decodeStoredLayout(current).recent : [],
      });
    };

    const subscriptions = [
      collection.subscribeChanges(mirror, { includeInitialState: true }),
      collection.subscribeChanges(save, { includeInitialState: true }),
      chatsCollection(workspaceId).subscribeChanges(save, { includeInitialState: true }),
    ];

    return () => {
      for (const subscription of subscriptions) subscription.unsubscribe();
    };
  });

  const save = (next: SidebarLayout) => {
    writePinnedOrder(userId, next.pinned);
    saveLayout(sidebarCollection(workspaceId), row, { workspaceId, userId }, next).catch(
      (error: Error) => {
        writePinnedOrder(userId, layout.pinned);
        toast.error(error.message);
      },
    );
  };

  const byId = new Map<string, Chat>(chatRows.map((chat) => [chat.id, chat]));

  return {
    chats: chatRows,
    /** Whether the chats are synced: until then `chats` is the device's last copy. */
    ready: chats.isReady,
    chatById: (id: string) => byId.get(id),
    layout,
    togglePin: (key: PinKey) => save({ ...layout, pinned: togglePin(layout.pinned, key) }),

    moveToFolder: (chatId: string, folderId: string | null) =>
      save({ ...layout, folders: moveToFolder(layout.folders, chatId, folderId) }),
    /** Makes a folder, optionally with chats in it, and returns its id. One save. */
    addFolder: (name: string, chatIds: readonly string[] = []) => {
      const folder: Folder = { id: createId(ID_PREFIXES.folder), name, chatIds: [] };

      editLayoutAt(workspaceId, userId, (current) => ({
        ...current,
        folders: moveAllToFolder(addFolder(current.folders, folder), chatIds, folder.id),
      }));

      return folder.id;
    },
    renameFolder: (id: string, name: string) =>
      save({ ...layout, folders: renameFolder(layout.folders, id, name) }),
    removeFolder: (id: string) => save({ ...layout, folders: removeFolder(layout.folders, id) }),

    // Edits for several chats at once (Overview's selection). Each is one save, made from the
    // layout as it is when called, so an edit after an awaited delete never undoes a newer one.
    /** Pins every chat not pinned yet; never unpins. */
    pinChats: (chatIds: readonly string[]) =>
      editLayoutAt(workspaceId, userId, (current) => ({
        ...current,
        pinned: pinAll(
          current.pinned,
          chatIds.map((id) => pinKey("chat", id)),
        ),
      })),
    moveChatsToFolder: (chatIds: readonly string[], folderId: string | null) =>
      editLayoutAt(workspaceId, userId, (current) => ({
        ...current,
        folders: moveAllToFolder(current.folders, chatIds, folderId),
      })),
    /** Drops deleted chats from Pinned, folders and Recents. */
    forgetChats: (chatIds: readonly string[]) =>
      editLayoutAt(workspaceId, userId, (current) => forgetChats(current, chatIds)),
  };
}

export type ChatsApi = ReturnType<typeof useChats>;
