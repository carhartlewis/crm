import { displayMessage } from "../chat/artifact-context.ts";
import { activeTurn } from "eve/events";
import { useWorkspaces } from "../../lib/workspace-directory.ts";
import { ArtifactPane } from "../chat/artifact-pane.tsx";
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@comp/ui/components/ai-elements/conversation";
import { ApprovalCard, type ApprovalItem } from "@comp/ui/patterns/approval-card";
import { ThinkingIndicator } from "@comp/ui/patterns/dot-matrix";
import { type ChatHistory, workflowAgentBase } from "@comp/core/api";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { SessionStreamEvent } from "eve/client";
import { useEveAgent } from "eve/react";
import { toast } from "sonner";
import { ChatMark } from "../brand.tsx";
import {
  ChatMessage,
  latestQuestions,
  QuestionPrompt,
  waitingApprovals,
} from "../chat/chat-view.tsx";
import { Composer } from "../chat/composer.tsx";
import { messageText, stepDetail, stepLabel, activityLabel } from "../chat/tool-steps.ts";
import { copyText } from "../../lib/clipboard.ts";
import { workflowKeys } from "../../lib/workflows.ts";
import { writingStore } from "../../lib/workflow-writing.ts";

export interface WorkflowChatProps {
  readonly name: string;
  readonly selectedStep?: string | undefined;
  readonly workflowId: string;
  readonly userId: string;
  readonly workspaceId: string;
  /** The member's saved chat with the `workflows` agent (`workflowChatQuery`). */
  readonly history: ChatHistory;
  /**
   * A system check (ADR 0057): the agent adds steps after its locked built-in step and never
   * changes the check itself, so the empty chat says that.
   */
  readonly check?: boolean;
}

/** What the empty chat says, for a workflow and for a check. */
const EMPTY_CHAT = {
  workflow: {
    title: "What should this workflow do?",
    description: "Say what starts it and what it does. The agent writes the steps and tests them.",
    placeholder: "Ask for a change",
  },
  check: {
    title: "What should happen after this check?",
    description:
      "The check itself is built in and stays as it is. Ask for steps that run after it, such as a Slack post with what it found.",
    placeholder: "Ask for a step after the check",
  },
} as const;

/**
 * The editor's left pane (spec 8.2, 8.4, 8.7): the member's chat with the `workflows` agent, through
 * the browser proxy (`/api/workflows/:id/agent`), on the chat page's pieces. Each streamed
 * `edit_workflow` call goes to the writing store, so the canvas draws the step as the agent
 * writes it; what the agent saves reaches the canvas through the synced workflow row. The agent's publish
 * and pause asks wait in the approval card, its questions in the question card.
 */
export function WorkflowChat({
  name,
  selectedStep,
  workflowId,
  userId,
  workspaceId,
  history,
  check = false,
}: WorkflowChatProps) {
  const empty = EMPTY_CHAT[check ? "check" : "workflow"];
  const workspace = useWorkspaces(workspaceId).find((row) => row.id === workspaceId);
  const queryClient = useQueryClient();

  const agent = useEveAgent({
    baseUrl: workflowAgentBase(workflowId),
    // SAFETY: the API passes eve's stream events through unchanged (`ChatHistory.events`).
    initialEvents: history.events as readonly SessionStreamEvent[],
    initialSession: history.session,
    resume: true,
  });

  // The saved history is behind once the chat moves on; the next visit reads it again.
  const historyChanged = () =>
    queryClient.invalidateQueries({ queryKey: workflowKeys.chat(userId, workspaceId, workflowId) });

  const send = useMutation({
    mutationFn: (text: string) => agent.send(text),
    onSettled: historyChanged,
    onError: (error) => toast.error(error.message),
  });

  const respond = useMutation({
    mutationFn: (answers: readonly { interactionId: string; optionId: string }[]) =>
      agent.respond([...answers]),
    onSettled: historyChanged,
    onError: (error) => toast.error(error.message),
  });

  const stop = useMutation({
    mutationFn: () => agent.cancel(),
    onSettled: historyChanged,
    onError: (error) => toast.error(error.message),
  });

  const working = agent.status === "busy";

  const answer = (interactionId: string, optionId: string) =>
    respond.mutate([{ interactionId, optionId }]);

  // Questions wait above the composer, one at a time; an answer just sent counts as answered.
  const sent = respond.isError ? [] : (respond.variables ?? []).map((item) => item.interactionId);
  const questions = latestQuestions(agent.messages);

  const pending = questions.filter(
    (question) => question.open && !sent.includes(question.interactionId),
  );

  const [question] = pending;
  const questionNumber = questions.length - pending.length + 1;

  // Publish and pause always ask (`approval: always()`); every waiting call is in one card.
  const waiting = waitingApprovals(agent.messages);

  const approvalItems: ApprovalItem[] = waiting.map(({ part, interactionId }) => ({
    id: interactionId,
    label: stepLabel(part),
    detail: stepDetail(part),
  }));

  const decide = (ids: readonly string[], optionId: "approve" | "deny") =>
    respond.mutate(ids.map((interactionId) => ({ interactionId, optionId })));

  // On each commit, the chat's calls go to the canvas.
  const report = writingStore.reportRef(workflowId, agent.messages);

  return (
    <ArtifactPane brand={workspace} messages={agent.messages}>
      <div ref={report} className="flex min-h-0 flex-1 flex-col" data-slot="workflow-chat">
        <Conversation className="min-h-0 flex-1">
          <ConversationContent className="mx-auto w-full max-w-3xl">
            {agent.messages.length === 0 && agent.status !== "resuming" ? (
              <ConversationEmptyState
                icon={<ChatMark />}
                title={empty.title}
                description={empty.description}
              />
            ) : (
              agent.messages.map((message) => {
                const text = messageText(displayMessage(message));

                return (
                  <ChatMessage
                    key={message.id}
                    message={message}
                    onAnswer={answer}
                    onAsk={(ask) => send.mutate(ask)}
                    actions={{
                      copy: text ? () => void copyText(text) : undefined,
                      retry: undefined,
                      edit: undefined,
                      branch: undefined,
                    }}
                  />
                );
              })
            )}

            {agent.error && (
              <p role="alert" className="text-sm text-pretty text-foreground">
                Eve couldn’t finish this response. Send a message to try again.
              </p>
            )}
          </ConversationContent>
          <ConversationScrollButton />
        </Conversation>
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 pb-4">
          {question && (
            <QuestionPrompt
              key={question.interactionId}
              question={question.prompt}
              title={
                questions.length > 1
                  ? `Question ${questionNumber} of ${questions.length}`
                  : question.title
              }
              options={question.options}
              onAnswer={(optionId) => answer(question.interactionId, optionId)}
            />
          )}
          {approvalItems.length > 0 && (
            <ApprovalCard
              title={
                approvalItems.length === 1
                  ? "The agent wants to make a change"
                  : `The agent wants to make ${approvalItems.length} changes`
              }
              description="Approve to let it go ahead, or deny and tell it what to do instead."
              items={approvalItems}
              disabled={respond.isPending}
              onApprove={(ids) => decide(ids, "approve")}
              onDeny={(ids) => decide(ids, "deny")}
            />
          )}
          {working && waiting.length === 0 && !question && (
            <ThinkingIndicator
              label={activityLabel(agent.messages, activeTurn(agent.view)?.turnId)}
            />
          )}
          <Composer
            context={{
              kind: check ? "check" : "workflow",
              id: workflowId,
              name: name.slice(0, 256),
              detail: selectedStep?.slice(0, 256),
            }}
            draftKey={`comp:draft:${userId}:${workspaceId}:workflow-${workflowId}`}
            status={working ? "streaming" : "ready"}
            disabled={agent.status === "resuming"}
            placeholder={empty.placeholder}
            onSend={(text, files) => {
              if (files.length > 0) toast.info("Files can't be sent to the workflow agent yet.");

              if (text) send.mutate(text);
            }}
            onStop={() => stop.mutate()}
          />
        </div>
      </div>
    </ArtifactPane>
  );
}
