import { FolderInput, parseSidebarLayout, type Folder } from "@comp/core/chat";
import { Option, Schema } from "effect";
import type { Chat } from "./chats.ts";

/**
 * The sidebar's last synced chats and folders, on this device, so Folders and Recents draw in the
 * first frame while sync catches up (ADR 0018). A per-device convenience: sync replaces it at
 * once, and a missing or broken copy only costs that head start. Copies saved before ADR 0034
 * hold more keys; decoding ignores them.
 */
const SnapshotChat = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  created_by_id: Schema.NullOr(Schema.String),
  title: Schema.String,
  created_at: Schema.String,
  updated_at: Schema.String,
  last_message_at: Schema.String,
  permission_mode: Schema.String,
});

const Snapshot = Schema.fromJsonString(
  Schema.Struct({
    chats: Schema.Array(SnapshotChat),
    folders: Schema.Array(FolderInput),
    recent: Schema.optional(Schema.Array(Schema.String)),
  }),
);

const decode = Schema.decodeUnknownOption(Snapshot);

export interface ChatSnapshot {
  readonly chats: readonly Chat[];
  readonly folders: readonly Folder[];
  /** The Recents order dragged into, so first paint matches the synced sidebar. */
  readonly recent: readonly string[];
}

const EMPTY: ChatSnapshot = { chats: [], folders: [], recent: [] };

/** The newest chats are enough for Recents, pins and folders on first paint. */
const MAX_CHATS = 200;

const storageKey = (userId: string, workspaceId: string) =>
  `comp:chat-snapshot:${userId}:${workspaceId}`;

export function readChatSnapshot(userId: string, workspaceId: string): ChatSnapshot {
  try {
    return Option.match(decode(localStorage.getItem(storageKey(userId, workspaceId)) ?? ""), {
      onNone: () => EMPTY,
      onSome: (stored) => ({
        chats: stored.chats,
        folders: parseSidebarLayout([], stored.folders).folders,
        recent: parseSidebarLayout([], [], stored.recent ?? []).recent,
      }),
    });
  } catch {
    return EMPTY;
  }
}

export function writeChatSnapshot(userId: string, workspaceId: string, snapshot: ChatSnapshot) {
  const chats = snapshot.chats
    .toSorted((a, b) => b.last_message_at.localeCompare(a.last_message_at))
    .slice(0, MAX_CHATS);

  try {
    localStorage.setItem(
      storageKey(userId, workspaceId),
      JSON.stringify({ chats, folders: snapshot.folders, recent: snapshot.recent }),
    );
  } catch {
    // Storage is full or blocked: the next load waits for sync.
  }
}
