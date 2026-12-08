import { useTableSelection } from "@comp/ui/patterns/data-table/use-table-selection";
import { PageShell, PageShellActions } from "@comp/ui/patterns/page-shell";
import { useLiveQuery } from "@tanstack/react-db";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { createLazyFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { frameworksCollection } from "../../../lib/compliance/frameworks.ts";
import { ArtifactPane, BrowserButton } from "../../../components/chat/artifact-pane.tsx";
import { ConnectedComposer } from "../../../components/chat/connected-composer.tsx";
import { PermissionModeMenu } from "../../../components/chat/permission-mode-menu.tsx";
import { lastPermissionMode, rememberPermissionMode } from "../../../lib/permission-mode.ts";
import type { PermissionMode } from "@comp/core/chat";
import { type ChatDialog, ChatDialogs } from "../../../components/chat/chat-dialogs.tsx";
import { useShareChats } from "../../../components/chat/share-menu.tsx";
import { DropdownMenuItem } from "@comp/ui/components/dropdown-menu";
import { useChats } from "../../../components/chat/use-chats.ts";
import { ChatHistory } from "../../../components/overview/chat-history.tsx";
import { ChatSelectionBar } from "../../../components/overview/chat-selection-bar.tsx";
import { ComingUp } from "../../../components/overview/coming-up.tsx";
import { WorkspacePageHeader } from "../../../components/shell/page-header.tsx";
import { prewarmChat, queueFirstMessage, seedNewChat } from "../../../lib/chat-api.ts";
import { startChatMutation } from "../../../lib/chats.ts";

export const Route = createLazyFileRoute("/_authed/_workspace/")({
  component: Overview,
});

/**
 * Overview (spec 4.3, ADR 0063): the viewer's coming tasks, their chats by day, and the new-chat
 * composer pinned at the bottom. New chats are private (ADR 0034).
 */
function Overview() {
  const { session } = Route.useRouteContext();
  const workspaceId = session.session.activeOrganizationId ?? "";

  return <NewChatForm key={workspaceId} userId={session.user.id} workspaceId={workspaceId} />;
}

function NewChatForm({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const navigate = useNavigate();

  const queryClient = useQueryClient();

  // The component is keyed by workspace, as `useChats` needs.
  const api = useChats(workspaceId, userId);
  const selection = useTableSelection(api.chats.map((chat) => chat.id));
  const [dialog, setDialog] = useState<ChatDialog | null>(null);
  const share = useShareChats(workspaceId);

  // Copy links shares the private ones first, so every link works (ADR 0066).
  const copySelected = async () => {
    const copied = await share.copyLinks(selection.ids.flatMap((id) => api.chatById(id) ?? []));

    if (copied) selection.clear();
  };

  const { data: frameworks } = useLiveQuery({
    query: (q) => q.from({ framework: frameworksCollection(workspaceId) }),
  });

  // New chats start in the person's mode, which their chats share (ADR 0033), until they pick one.
  const [picked, setPermissionMode] = useState<PermissionMode | null>(null);
  const permissionMode = picked ?? lastPermissionMode(userId, api.chats);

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
        {/* The page scrolls under the composer, which sticks to the bottom of the view. */}
        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-stable">
          {/* Wider gutters from `sm` hold the chat rows' checkboxes, left of the rows. */}
          <div className="mx-auto flex min-h-full w-full max-w-3xl flex-col px-4 sm:px-8">
            <div className="flex flex-col gap-10 pt-6 pb-8 sm:pt-10">
              <ComingUp workspaceId={workspaceId} userId={userId} />
              <ChatHistory
                chats={api.chats}
                loading={!api.ready && api.chats.length === 0}
                api={api}
                userId={userId}
                workspaceId={workspaceId}
                selection={selection}
                onRequest={setDialog}
              />
            </div>
            <div className="animate-enter enter-delay-3 sticky bottom-0 z-10 mt-auto bg-linear-to-t from-background via-background to-background/0 pt-6 pb-4">
              {/* The composer's dark tint is see-through; this keeps rows from showing under it. */}
              <div className="relative rounded-xl bg-background">
                <ConnectedComposer
                  beam
                  placeholder="Ask about your controls, evidence, vendors or risks."
                  workspaceId={workspaceId}
                  userId={userId}
                  draftKey={`comp:draft:${userId}:${workspaceId}:new`}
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
                {/* Floats just above the composer while chats are selected, never over it. */}
                <ChatSelectionBar
                  selection={selection}
                  api={api}
                  onRequest={setDialog}
                  moreItems={
                    <DropdownMenuItem onClick={() => void copySelected()}>
                      Copy links
                    </DropdownMenuItem>
                  }
                />
              </div>
            </div>
          </div>
        </div>
      </ArtifactPane>
      {dialog && (
        <ChatDialogs
          dialog={dialog}
          api={api}
          workspaceId={workspaceId}
          onClose={() => setDialog(null)}
          // The selection's own dialogs clear it once their change is made.
          onDone={
            dialog.kind === "new-folder-for" || dialog.kind === "delete-chats"
              ? selection.clear
              : undefined
          }
        />
      )}
    </PageShell>
  );
}
