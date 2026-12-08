import { chatKindRank, isChatKind } from "@comp/core/chat";
import { Clock, Effect } from "effect";
import type { ChatRow, ChatsStoreService, ChatTx } from "./chats-store.ts";

export interface MemorySidebar {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly pinned: readonly string[];
  readonly folders: readonly unknown[];
  readonly recent: readonly string[];
}

interface Rows {
  chats: Map<string, ChatRow & { lastMessageAt: number }>;
  sidebars: Map<string, MemorySidebar>;
}

const copy = (rows: Rows): Rows => ({
  chats: new Map(rows.chats),
  sidebars: new Map(rows.sidebars),
});

/**
 * In-memory `ChatsStore` for tests. Members are `workspaceId:userId:role` triples; `names` maps
 * user ids to names; txids count up; a transaction that fails leaves the rows unchanged. Times
 * follow the Effect `Clock`.
 */
export function createMemoryChatStore(
  members: Iterable<string>,
  names: Readonly<Record<string, string>> = {},
) {
  const roles = new Map<string, string>();

  for (const member of members) {
    const [workspaceId, userId, role = "member"] = member.split(":");

    roles.set(`${workspaceId}:${userId}`, role);
  }

  let rows: Rows = { chats: new Map(), sidebars: new Map() };
  let txid = 1000;

  const role = (workspaceId: string, userId: string) =>
    Effect.sync(() => roles.get(`${workspaceId}:${userId}`) ?? null);

  const txOf = (draft: Rows): ChatTx => ({
    role,
    chat: (id) => Effect.sync(() => draft.chats.get(id) ?? null),
    insertChat: (row) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        draft.chats.set(row.id, { ...row, lastMessageAt: now });
      }),
    updateChat: (id, patch) =>
      Effect.sync(() => {
        const chat = draft.chats.get(id);

        if (chat) draft.chats.set(id, { ...chat, ...patch });
      }),
    setModeForUser: (workspaceId, userId, mode) =>
      Effect.sync(() => {
        for (const [id, chat] of draft.chats) {
          if (
            chat.workspaceId === workspaceId &&
            chat.createdById === userId &&
            chat.permissionMode !== "plan"
          ) {
            draft.chats.set(id, { ...chat, permissionMode: mode });
          }
        }
      }),
    deleteChat: (id) =>
      Effect.sync(() => {
        draft.chats.delete(id);
      }),
    sidebarId: (workspaceId, userId) =>
      Effect.sync(
        () =>
          [...draft.sidebars.values()].find(
            (row) => row.workspaceId === workspaceId && row.userId === userId,
          )?.id ?? null,
      ),
    saveSidebar: ({ id, workspaceId, userId, layout, saveRecent }) =>
      Effect.sync(() => {
        const recent = saveRecent ? layout.recent : (draft.sidebars.get(id)?.recent ?? []);

        draft.sidebars.set(id, { id, workspaceId, userId, ...layout, recent });
      }),
  });

  const store: ChatsStoreService = {
    role,
    chat: (id) => Effect.sync(() => rows.chats.get(id) ?? null),
    chatBySession: (sessionId) =>
      Effect.sync(
        () => [...rows.chats.values()].find((chat) => chat.sessionId === sessionId) ?? null,
      ),
    userName: (userId) => Effect.sync(() => names[userId] ?? null),
    setAutoTitle: (id, title) =>
      Effect.sync(() => {
        const chat = rows.chats.get(id);

        if (!chat || chat.autoTitle === false) return false;

        rows.chats.set(id, { ...chat, title, autoTitle: false });

        return true;
      }),
    touch: (id) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const chat = rows.chats.get(id);

        if (chat) rows.chats.set(id, { ...chat, lastMessageAt: now });
      }),
    raiseKind: (id, kind) =>
      Effect.sync(() => {
        const chat = rows.chats.get(id);
        const stored = chat?.kind ?? "chat";

        if (!chat || !isChatKind(stored) || chatKindRank(stored) >= chatKindRank(kind))
          return false;

        rows.chats.set(id, { ...chat, kind });

        return true;
      }),
    transact: (f) =>
      Effect.suspend(() => {
        const draft = copy(rows);

        return Effect.map(f(txOf(draft)), (result) => {
          rows = draft;
          txid += 1;

          return { result, txid };
        });
      }),
  };

  /** Takes the user out of the workspace, as better-auth does when they leave or are removed. */
  const removeMember = (workspaceId: string, userId: string) => {
    roles.delete(`${workspaceId}:${userId}`);
  };

  return { store, rows: () => rows, removeMember };
}
