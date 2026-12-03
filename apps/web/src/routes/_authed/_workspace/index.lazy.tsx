import { PageShell, PageShellActions } from "@comp/ui/patterns/page-shell";
import { useLiveQuery } from "@tanstack/react-db";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createLazyFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { ChatMark } from "../../../components/brand.tsx";
import { ArtifactPane, BrowserButton } from "../../../components/chat/artifact-pane.tsx";
import { Composer } from "../../../components/chat/composer.tsx";
import { PermissionModeMenu } from "../../../components/chat/permission-mode-menu.tsx";
import { lastPermissionMode, rememberPermissionMode } from "../../../lib/permission-mode.ts";
import type { PermissionMode } from "@comp/core/chat";
import { WorkspacePageHeader } from "../../../components/shell/page-header.tsx";
import { prewarmChat, queueFirstMessage, seedNewChat } from "../../../lib/chat-api.ts";
import { chatsCollection, startChatMutation } from "../../../lib/chats.ts";

export const Route = createLazyFileRoute("/_authed/_workspace/")({
  component: NewChat,
});

/** New chat: the composer (ADR 0018). New chats are private (ADR 0034). */
function NewChat() {
  const { session } = Route.useRouteContext();
  const workspaceId = session.session.activeOrganizationId ?? "";

  return <NewChatForm key={workspaceId} userId={session.user.id} workspaceId={workspaceId} />;
}

function NewChatForm({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const navigate = useNavigate();

  const queryClient = useQueryClient();

  // New chats start in the person's mode, which their chats share (ADR 0033), until they pick one.
  const chats = useLiveQuery(() => chatsCollection(workspaceId));
  const [picked, setPermissionMode] = useState<PermissionMode | null>(null);
  const permissionMode = picked ?? lastPermissionMode(userId, chats.data ?? []);

  const start = useMutation({
    ...startChatMutation,
    onSuccess: ({ id, sessionId }, { text, files = [] }) => {
      // The chat page renders without a round trip and sends the message as it mounts.
      seedNewChat(queryClient, userId, id, sessionId);
      queueFirstMessage(id, { text, files });
      void navigate({ to: "/chats/$chatId", params: { chatId: id } });
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <PageShell contained width="full">
      <WorkspacePageHeader>
        <PageShellActions>
          <BrowserButton />
        </PageShellActions>
      </WorkspacePageHeader>
      <ArtifactPane allowBrowser messages={[]}>
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="animate-enter flex flex-1 flex-col items-center justify-center gap-3 px-4 text-center select-none">
            <ChatMark />
            <h1 className="text-2xl font-medium tracking-tight text-balance">
              What's on your mind?
            </h1>
            <p className="text-sm text-pretty text-muted-foreground">
              Ask a question, find something, or work through an idea.
            </p>
          </div>
          <div className="animate-enter enter-delay-1 mx-auto w-full max-w-3xl px-4 pb-4">
            <Composer
              focusOnMount
              status={start.isPending || start.isSuccess ? "submitted" : "ready"}
              disabled={start.isPending || start.isSuccess}
              onTypingStart={() => prewarmChat()}
              tools={
                <PermissionModeMenu
                  value={permissionMode}
                  onChange={(mode) => {
                    setPermissionMode(mode);
                    rememberPermissionMode(userId, mode);
                  }}
                />
              }
              onSend={(text, files) =>
                start.mutate({
                  workspaceId,
                  userId,
                  text,
                  files,
                  permissionMode,
                })
              }
            />
          </div>
        </div>
      </ArtifactPane>
    </PageShell>
  );
}
