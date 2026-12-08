import type { ChatSummary } from "@comp/core/api";
import { createFileRoute, notFound, redirect } from "@tanstack/react-router";
import { isNotFound } from "../../../../lib/api-fetch.ts";
import { chatHistoryQuery, chatSummaryQuery, recommendations } from "../../../../lib/chat-api.ts";
import { LINK_WORKSPACE, linkedWorkspace, workspaceForLink } from "../../../../lib/chat-link.ts";
import { workspacesQuery } from "../../../../lib/session.ts";

/**
 * One chat. The loader reads its saved events (Redis on the server), so hovering the chat in the
 * sidebar has them ready before the click. A chat opened before renders from the cached copy at
 * once: the page follows the live stream from that copy's cursor, so it is always safe to show.
 *
 * A chat shared by link (ADR 0066) opens read-only for the other members of its workspace: its
 * link names the workspace, which becomes active first, and the page reads the chat's summary,
 * because a reader's chat isn't in their synced chats. A chat the viewer may not read is Not
 * found. The page is in $chatId.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/chats/$chatId")({
  beforeLoad: async ({ context: { queryClient, session }, location, params }) => {
    const linked = linkedWorkspace(location.searchStr);

    const workspaces =
      linked === null ? [] : await queryClient.fetchQuery(workspacesQuery(session.user.id));

    const move = workspaceForLink(
      linked,
      session.session.activeOrganizationId,
      workspaces.map((workspace) => workspace.id),
    );

    if (move === "elsewhere") throw notFound();

    if (move === "switch" && linked !== null) {
      const { switchWorkspace } = await import("../../../../lib/workspaces.ts");

      await switchWorkspace(queryClient, linked);

      // The guards run again with the new active workspace; the link has done its job.
      const search = new URLSearchParams(location.searchStr);

      search.delete(LINK_WORKSPACE);

      throw redirect({
        href: `/chats/${encodeURIComponent(params.chatId)}${search.size ? `?${search}` : ""}`,
        replace: true,
      });
    }
  },
  loader: async ({ context: { queryClient, session }, params }) => {
    const userId = session.user.id;
    const workspaceId = session.session.activeOrganizationId;

    const draft = () => {
      if (workspaceId)
        void queryClient.prefetchQuery(
          recommendations(
            `comp:draft:${userId}:${workspaceId}:${params.chatId}`,
            params.chatId,
            "",
          ),
        );
    };

    // The syncs start alongside; the page doesn't wait for them. The user's own chat is in their
    // synced chats (a new one is, optimistically), so only another chat needs its summary.
    const own = workspaceId
      ? await import("../../../../lib/chats.ts").then(({ chatsCollection, preloadChats }) => {
          preloadChats(workspaceId);

          return chatsCollection(workspaceId).has(params.chatId);
        })
      : false;

    if (own) draft();

    const summary: Promise<ChatSummary | null> = own
      ? Promise.resolve(null)
      : queryClient.ensureQueryData(chatSummaryQuery(userId, params.chatId));

    try {
      const [loaded, history] = await Promise.all([
        summary,
        queryClient.ensureQueryData(chatHistoryQuery(userId, params.chatId)),
      ]);

      // A reader can't write here, so composer suggestions are only for the starter.
      if (!own && loaded && !loaded.readOnly) draft();

      return { summary: loaded, history };
    } catch (error) {
      // Not the viewer's chat, not shared, or gone: the same Not found for all three.
      if (error instanceof Error && isNotFound(error)) throw notFound();

      throw error;
    }
  },
});
