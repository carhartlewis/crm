import { PageShell, PageShellActions } from "@comp/ui/patterns/page-shell";
import { useLiveQuery } from "@tanstack/react-db";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createLazyFileRoute, useNavigate } from "@tanstack/react-router";
import { FrameworkScoresSkeleton } from "@comp/ui/patterns/framework-scores";
import { preloadable } from "@comp/ui/lib/preloadable";
import { Suspense, useState } from "react";
import { toast } from "sonner";
import { frameworksCollection } from "../../../lib/compliance/frameworks.ts";
import { ChatMark } from "../../../components/brand.tsx";
import { ArtifactPane, BrowserButton } from "../../../components/chat/artifact-pane.tsx";
import { ConnectedComposer } from "../../../components/chat/connected-composer.tsx";
import { PermissionModeMenu } from "../../../components/chat/permission-mode-menu.tsx";
import { lastPermissionMode, rememberPermissionMode } from "../../../lib/permission-mode.ts";
import type { PermissionMode } from "@comp/core/chat";
import { WorkspacePageHeader } from "../../../components/shell/page-header.tsx";
import { prewarmChat, queueFirstMessage, seedNewChat } from "../../../lib/chat-api.ts";
import { chatsCollection, startChatMutation } from "../../../lib/chats.ts";

// The score cards read synced rows: their own chunk, started with the page.
const OverviewScores = preloadable(
  () => import("../../../components/frameworks/overview-scores.tsx"),
);

void OverviewScores.preload();

export const Route = createLazyFileRoute("/_authed/_workspace/")({
  component: Overview,
});

/** Overview (spec 4.3): the framework cards, then a new chat. New chats are private (ADR 0034). */
function Overview() {
  const { session } = Route.useRouteContext();
  const workspaceId = session.session.activeOrganizationId ?? "";

  return <NewChatForm key={workspaceId} userId={session.user.id} workspaceId={workspaceId} />;
}

function NewChatForm({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const navigate = useNavigate();

  const queryClient = useQueryClient();

  // New chats start in the person's mode, which their chats share (ADR 0033), until they pick one.
  const chats = useLiveQuery(() => chatsCollection(workspaceId));

  const { data: frameworks } = useLiveQuery({
    query: (q) => q.from({ framework: frameworksCollection(workspaceId) }),
  });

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
          <div className="flex flex-1 flex-col items-center justify-center gap-6 px-4">
            <div className="animate-enter w-full max-w-3xl">
              <Suspense fallback={<FrameworkScoresSkeleton />}>
                <OverviewScores userId={userId} workspaceId={workspaceId} />
              </Suspense>
            </div>
            <div className="animate-enter enter-delay-1 flex flex-col items-center gap-3 text-center select-none">
              <ChatMark />
              <h1 className="text-2xl font-medium tracking-tight text-balance">
                What's on your mind?
              </h1>
              <p className="text-sm text-pretty text-muted-foreground">
                Ask about your controls, evidence, vendors or risks.
              </p>
            </div>
          </div>
          <div className="animate-enter enter-delay-2 mx-auto w-full max-w-3xl px-4 pb-4">
            <ConnectedComposer
              workspaceId={workspaceId}
              userId={userId}
              draftKey={`comp:draft:${userId}:${workspaceId}:new`}
              showUpload
              frameworks={frameworks?.filter((framework) => framework.status === "active")}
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
