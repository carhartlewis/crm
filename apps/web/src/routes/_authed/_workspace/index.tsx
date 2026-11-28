import { createFileRoute } from "@tanstack/react-router";
import { prewarmChat } from "../../../lib/chat-api.ts";

/**
 * New chat (ADR 0018), the workspace's home. The loader asks for a prewarmed eve session and
 * starts the chat syncs through a dynamic import, so TanStack DB stays out of cold entry. The
 * page is in index.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/")({
  loader: ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId;

    if (!workspaceId) return;

    prewarmChat();

    // Started, not awaited: the page reads synced data as it arrives.
    void import("../../../lib/chats.ts").then(({ preloadChats }) => preloadChats(workspaceId));
  },
});
