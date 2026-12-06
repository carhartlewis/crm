import { Schema } from "effect";
import { type AgentCaller, callerHeaders } from "../chats/chat-agent.ts";

/**
 * The `workflows` eve agent's chat beside a workflow (spec 6). The API forwards a member's
 * requests with the proxy secret and the caller headers, plus `x-comp-workflow-id`: the agent's
 * tools read the workflow from that header, never from the model. The eve client,
 * `WorkflowEditorAgent`, is in `workflow-editor-agent-adapter.ts`, and
 * `drafts/editor-agent-adapter.ts` makes it the `EditorAgent` service. Tests inject a fake.
 */

/** The member a request acts for, and the workflow their chat is about. */
export interface EditorCaller extends AgentCaller {
  readonly workspaceId: string;
  readonly workflowId: string;
}

/** The caller headers with the workflow the chat is bound to. */
export function editorHeaders(secret: string, caller: EditorCaller) {
  return { ...callerHeaders(secret, caller), "x-comp-workflow-id": caller.workflowId };
}

const SessionEnd = Schema.Struct({ type: Schema.Literal("session.ended") });

/** Whether a stream event is the session's end. */
export const isSessionEnd = Schema.is(SessionEnd);
