import { Button } from "@comp/ui/components/button";
import {
  PageShell,
  PageShellActions,
  PageShellHeading,
  PageShellTitle,
} from "@comp/ui/patterns/page-shell";
import { createLazyFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import {
  ChatMenu,
  type ChatMenuRequest,
  MenuIcon,
} from "../../../../components/chat/chat-menu.tsx";
import { BrowserButton } from "../../../../components/chat/artifact-pane.tsx";
import { ChatView } from "../../../../components/chat/chat-view.tsx";
import { ChatDialogs } from "../../../../components/chat/chat-dialogs.tsx";
import { useChats } from "../../../../components/chat/use-chats.ts";
import { skillsCollection } from "../../../../lib/skills.ts";
import { useLiveQuery } from "@tanstack/react-db";
import { WorkspacePageHeader } from "../../../../components/shell/page-header.tsx";
import {
  branchMessage,
  chatHistoryQuery,
  peekFirstMessage,
  queueFirstMessage,
  READER_REFRESH_MS,
  seedNewChat,
} from "../../../../lib/chat-api.ts";
import { startChatMutation, updateChatMutation } from "../../../../lib/chats.ts";
import { rememberPermissionMode } from "../../../../lib/permission-mode.ts";
import { isPermissionMode } from "@comp/core/chat";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ChatHistory, ChatSummary } from "@comp/core/api";
import { ConversationEmptyState } from "@comp/ui/components/ai-elements/conversation";
import { ReadOnlyLabel, SharedBadge } from "../../../../components/chat/share-menu.tsx";
import { isNotFound } from "../../../../lib/api-fetch.ts";
import { isShared } from "../../../../lib/chat-link.ts";

export const Route = createLazyFileRoute("/_authed/_workspace/chats/$chatId")({
  component: ChatPage,
});

/**
 * One chat, full size in the content area: the starter's live chat, or a chat shared by link
 * that another member of its workspace reads (ADR 0066).
 */
function ChatPage() {
  const { chatId } = Route.useParams();
  const { session } = Route.useRouteContext();
  const { summary, history } = Route.useLoaderData();
  const userId = session.user.id;
  const workspaceId = session.session.activeOrganizationId ?? "";

  if (summary?.readOnly)
    return (
      <ReaderPage
        key={chatId}
        chatId={chatId}
        userId={userId}
        workspaceId={workspaceId}
        summary={summary}
        history={history}
      />
    );

  return (
    <StarterPage
      chatId={chatId}
      userId={userId}
      workspaceId={workspaceId}
      title={summary?.title}
      history={history}
    />
  );
}

/**
 * A chat another member shared by link, read-only: its saved events, read again every few
 * seconds while the page shows and on focus, since a reader never follows the live stream.
 * Once the starter stops sharing, the next read is refused and the chat goes.
 */
function ReaderPage({
  chatId,
  userId,
  workspaceId,
  summary,
  history: loaded,
}: {
  chatId: string;
  userId: string;
  workspaceId: string;
  summary: ChatSummary;
  history: ChatHistory;
}) {
  const history = useQuery({
    ...chatHistoryQuery(userId, chatId),
    initialData: loaded,
    // The loader just read it: the next read is the interval's.
    staleTime: READER_REFRESH_MS,
    // Not found means the starter stopped sharing: say so at once, and stop asking.
    retry: (count, error) => !isNotFound(error) && count < 3,
    refetchInterval: (query) => (isNotFound(query.state.error) ? false : READER_REFRESH_MS),
    refetchOnWindowFocus: (query) => (isNotFound(query.state.error) ? false : "always"),
  });

  const gone = history.isError && isNotFound(history.error);

  return (
    <PageShell contained width="full">
      <WorkspacePageHeader>
        <PageShellHeading>
          <PageShellTitle className="select-text">{summary.title}</PageShellTitle>
        </PageShellHeading>
        <PageShellActions>
          <ReadOnlyLabel starterName={summary.starterName} />
        </PageShellActions>
      </WorkspacePageHeader>
      {gone ? (
        <ConversationEmptyState
          title="This chat isn't shared anymore"
          description="Ask the person who started it to share it again."
        />
      ) : (
        <ChatView
          key={chatId}
          readOnly
          workspaceId={workspaceId}
          starterName={summary.starterName}
          history={history.data}
        />
      )}
    </PageShell>
  );
}

/** The user's own chat: live, with the composer and the chat's menu. */
function StarterPage({
  chatId,
  userId,
  workspaceId,
  title: loadedTitle,
  history,
}: {
  chatId: string;
  userId: string;
  workspaceId: string;
  /** The title the loader read, until sync has the chat. */
  title: string | undefined;
  history: ChatHistory;
}) {
  const api = useChats(workspaceId, userId);

  // Enabled workspace skills, synced, for the composer's `/` commands.
  const skillRows = useLiveQuery(() => skillsCollection(workspaceId));

  const skills = (skillRows.data ?? []).flatMap((skill) =>
    skill.enabled ? [{ name: skill.name, description: skill.description }] : [],
  );

  const chat = api.chatById(chatId);
  const title = chat?.title ?? loadedTitle ?? "Chat";
  const [dialog, setDialog] = useState<ChatMenuRequest | null>(null);

  const rename = useMutation({
    ...updateChatMutation,
    onError: (error) => toast.error(error.message),
  });

  const queryClient = useQueryClient();
  const navigate = useNavigate();

  // "New chat from here": the same mode, the earlier conversation as its first message.
  const branch = useMutation({
    ...startChatMutation,
    onSuccess: ({ id, sessionId }, { text }) => {
      seedNewChat(queryClient, userId, id, sessionId);
      queueFirstMessage(id, { text, files: [] });
      void navigate({ to: "/chats/$chatId", params: { chatId: id } });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <PageShell contained width="full">
      <WorkspacePageHeader>
        <PageShellHeading>
          <PageShellTitle className="select-text">{title}</PageShellTitle>
        </PageShellHeading>
        <PageShellActions>
          {chat && isShared(chat) && <SharedBadge />}
          <BrowserButton />
          {chat && (
            <ChatMenu
              chat={chat}
              api={api}
              userId={userId}
              workspaceId={workspaceId}
              onRequest={setDialog}
              trigger={
                <Button variant="ghost" size="icon-sm" aria-label="Chat options">
                  <MenuIcon />
                </Button>
              }
            />
          )}
        </PageShellActions>
      </WorkspacePageHeader>
      <ChatView
        context={
          chat?.record_kind && chat.record_id
            ? { kind: chat.record_kind, id: chat.record_id, name: "" }
            : undefined
        }
        workspaceId={workspaceId}
        // Another chat is another session: a fresh store and stream.
        key={chatId}
        chatId={chatId}
        userId={userId}
        title={title}
        permissionMode={chat?.permission_mode ?? "manual"}
        onPermissionModeChange={(mode) => {
          // The mode picked last is also where the next new chat starts.
          rememberPermissionMode(userId, mode);

          return rename.mutateAsync({ workspaceId, id: chatId, permissionMode: mode });
        }}
        history={history}
        firstMessage={peekFirstMessage(chatId)?.text}
        skills={skills}
        onBranch={(transcript) => {
          const mode = chat?.permission_mode ?? "";

          branch.mutate({
            workspaceId,
            userId,
            text: branchMessage(title, transcript),
            title: `${title} (continued)`,
            permissionMode: isPermissionMode(mode) ? mode : "manual",
          });
        }}
      />
      {dialog && (
        <ChatDialogs
          dialog={dialog}
          api={api}
          workspaceId={workspaceId}
          onClose={() => setDialog(null)}
        />
      )}
    </PageShell>
  );
}
