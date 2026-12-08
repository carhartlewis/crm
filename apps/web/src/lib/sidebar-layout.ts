import { type Folder, type PinKey, pinKey, type SidebarLayout } from "@comp/core/chat";

/**
 * Pure edits to a user's sidebar layout (ADR 0018): the Pinned chats order and personal folders. The
 * chat nav applies one, then saves the whole row; the API runs the same rules again.
 */

/** Pins a chat at the end of Pinned chats, or unpins it. */
export function togglePin(order: readonly PinKey[], key: PinKey): PinKey[] {
  return order.includes(key) ? order.filter((item) => item !== key) : [...order, key];
}

/**
 * Pins every key that isn't pinned yet, at the end in the order given. Never unpins: a bulk Pin on
 * a mixed selection leaves the pinned ones where they are.
 */
export function pinAll(order: readonly PinKey[], keys: readonly PinKey[]): PinKey[] {
  return [...new Set([...order, ...keys])];
}

/** Pins `key` at `index` in the order (moving it there if it is already pinned). */
export function pinAt(order: readonly PinKey[], key: PinKey, index: number): PinKey[] {
  const at = order.slice(0, index).filter((item) => item === key).length;
  const without = order.filter((item) => item !== key);
  const place = Math.max(0, Math.min(index - at, without.length));

  return [...without.slice(0, place), key, ...without.slice(place)];
}

/** Puts a chat in a folder (taking it out of any other), or in none with `null`. */
export function moveToFolder(
  folders: readonly Folder[],
  chatId: string,
  folderId: string | null,
): Folder[] {
  return folders.map((folder) => {
    const without = folder.chatIds.filter((id) => id !== chatId);

    return {
      ...folder,
      chatIds: folder.id === folderId ? [chatId, ...without] : without,
    };
  });
}

/**
 * Puts several chats in a folder at once (taking each out of any other), at the top in the order
 * given, or in none with `null`.
 */
export function moveAllToFolder(
  folders: readonly Folder[],
  chatIds: readonly string[],
  folderId: string | null,
): Folder[] {
  const moving = new Set(chatIds);

  return folders.map((folder) => {
    const without = folder.chatIds.filter((id) => !moving.has(id));

    return { ...folder, chatIds: folder.id === folderId ? [...moving, ...without] : without };
  });
}

export function addFolder(folders: readonly Folder[], folder: Folder): Folder[] {
  return [...folders, folder];
}

export function renameFolder(folders: readonly Folder[], id: string, name: string): Folder[] {
  return folders.map((folder) => (folder.id === id ? { ...folder, name } : folder));
}

/** Deletes a folder; its chats go back to Recents. */
export function removeFolder(folders: readonly Folder[], id: string): Folder[] {
  return folders.filter((folder) => folder.id !== id);
}

/** The folder a chat is in, if any. */
export function folderOf(folders: readonly Folder[], chatId: string) {
  return folders.find((folder) => folder.chatIds.includes(chatId));
}

/** Drops several deleted chats from Pinned, every folder and the Recents order, in one edit. */
export function forgetChats(layout: SidebarLayout, chatIds: readonly string[]): SidebarLayout {
  const gone = new Set(chatIds);
  const keys = new Set(chatIds.map((id) => pinKey("chat", id)));

  return {
    pinned: layout.pinned.filter((item) => !keys.has(item)),
    folders: moveAllToFolder(layout.folders, chatIds, null),
    recent: layout.recent.filter((id) => !gone.has(id)),
  };
}

/** The sidebar collection as `withStoredRow` reads it. */
export interface LayoutSource<Row> {
  readonly values: () => Iterable<Row>;
  readonly isReady: () => boolean;
  readonly preload: () => Promise<void>;
}

/**
 * Runs `apply` with the user's stored row once it is known: at once when the row is there or the
 * sync is ready (no row then means none is stored), and otherwise when the sync is ready. An edit
 * made from an empty layout before then would replace the stored folders and Recents on save.
 */
export function withStoredRow<Row>(
  source: LayoutSource<Row>,
  apply: (row: Row | undefined) => void,
): Promise<void> {
  const known = () => apply([...source.values()][0]);

  if ([...source.values()].length > 0 || source.isReady()) {
    known();

    return Promise.resolve();
  }

  return source.preload().then(known);
}

export interface RecentChat {
  readonly id: string;
  readonly created_by_id: string | null;
  readonly last_message_at: string;
}

export const RECENTS_LIMIT = 20;

/**
 * Recents: the chats you started (ADR 0034) that are neither pinned nor in a folder. Chats placed
 * by a drag keep their saved order; newer ones go above them, newest message first.
 */
export function recentChats<C extends RecentChat>(
  chats: readonly C[],
  layout: SidebarLayout,
  userId: string,
): C[] {
  const placed = new Set([
    ...layout.folders.flatMap((folder) => folder.chatIds),
    ...layout.pinned.flatMap((key) => (key.startsWith("chat:") ? [key.slice(5)] : [])),
  ]);

  const order = new Map(layout.recent.map((id, index) => [id, index]));

  return chats
    .filter((chat) => chat.created_by_id === userId && !placed.has(chat.id))
    .toSorted((a, b) => {
      const placeA = order.get(a.id);
      const placeB = order.get(b.id);

      if (placeA !== undefined && placeB !== undefined) return placeA - placeB;

      if (placeA !== undefined || placeB !== undefined) return placeA === undefined ? -1 : 1;

      return b.last_message_at.localeCompare(a.last_message_at);
    })
    .slice(0, RECENTS_LIMIT);
}
