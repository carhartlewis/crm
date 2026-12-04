import { createFileRoute } from "@tanstack/react-router";
import { recommendations, prewarmChat } from "../../../lib/chat-api.ts";

/**
 * Overview (spec 4.3), the workspace's home: the framework cards above a new chat. The loader
 * asks for a prewarmed eve session and starts the chat and score syncs through dynamic imports,
 * so TanStack DB stays out of cold entry. The page is in index.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/")({
  loader: ({ context: { queryClient, session } }) => {
    const workspaceId = session.session.activeOrganizationId;

    if (!workspaceId) return;

    prewarmChat();
    void queryClient.prefetchQuery(
      recommendations(`comp:draft:${session.user.id}:${workspaceId}:new`, null, ""),
    );

    // Started, not awaited: the page reads synced data as it arrives.
    void import("../../../lib/chats.ts").then(({ preloadChats }) => preloadChats(workspaceId));
    void import("../../../lib/compliance/frameworks.ts").then(({ preloadScores }) =>
      preloadScores(workspaceId),
    );
  },
});
