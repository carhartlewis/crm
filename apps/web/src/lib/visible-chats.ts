import { useLiveQuery } from "@tanstack/react-db";
import { type Chat, chatsCollection } from "./chats.ts";

/**
 * The chats this person can see, live and newest first, for ⌘K. The synced shape already holds
 * exactly these: the ones they started, plus chats teammates shared with them earlier (ADR 0034).
 */
export function useVisibleChats(workspaceId: string): readonly Chat[] {
  const { data = [] } = useLiveQuery({
    query: (q) => q.from({ chat: chatsCollection(workspaceId) }),
  });

  return data.toSorted((a, b) => b.last_message_at.localeCompare(a.last_message_at));
}
