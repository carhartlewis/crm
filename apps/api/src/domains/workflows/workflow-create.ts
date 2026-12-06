import { Invalid } from "@comp/core/api";
import { createId, ID_PREFIXES, isRecordId } from "@comp/core/ids";
import { Effect } from "effect";
import type { EditorAgentService } from "./drafts/editor-agent-adapter.ts";
import type { WorkflowAdminStoreService } from "./workflow-admin-store.ts";
import { definitionJson } from "./workflow-store.ts";
import {
  draftOf,
  UNTITLED_WORKFLOW,
  workflowDescriptionProblem,
  workflowNameProblem,
} from "./workflow-draft.ts";
import type { EditorCaller } from "./workflow-editor-agent.ts";

/**
 * Creating a workflow draft, shared by the `Workflows` service (New workflow) and
 * `comp__start_workflow` (through `WorkflowDrafts.start`), which cannot depend on the engine. It
 * holds no rights checks: any member creates a workspace workflow.
 */

export interface CreateDraftInput {
  readonly id: string;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly message?: string | undefined;
}

/** The member who creates the draft, in their workspace. */
export interface DraftCreator {
  readonly userId: string;
  readonly workspaceId: string;
  readonly name: string;
  readonly email: string;
}

/**
 * Creates an empty workspace draft and, with a message, starts the member's editor chat with it.
 * Used by the browser's New workflow and by `comp__start_workflow`. A retry with the same id by the
 * same member finds the draft and finishes starting its chat.
 */
export const createWorkflowDraft = Effect.fnUntraced(function* (
  store: WorkflowAdminStoreService,
  agent: EditorAgentService,
  caller: DraftCreator,
  input: CreateDraftInput,
) {
  if (!isRecordId(ID_PREFIXES.workflow, input.id))
    return yield* new Invalid({ message: "That workflow id is not valid." });

  const name = input.name?.trim() || UNTITLED_WORKFLOW;
  const description = input.description?.trim() ?? "";
  const problem = workflowNameProblem(name) ?? workflowDescriptionProblem(description);

  if (problem) return yield* new Invalid({ message: problem });

  const created = yield* store.createWorkflow({
    id: input.id,
    workspaceId: caller.workspaceId,
    name,
    description,
    draftDefinition: definitionJson(draftOf(null)),
    createdBy: caller.userId,
  });

  let txid = created.txid;

  if (!created.created) {
    const existing = yield* store.workflow(caller.workspaceId, input.id);

    if (existing?.createdBy !== caller.userId)
      return yield* new Invalid({ message: "That workflow id is already used." });

    // A write the shape will show, so the client's txid arrives.
    txid = (yield* store.updateWorkflow(caller.workspaceId, input.id, { name: existing.name }))
      .txid;
  }

  const message = input.message?.trim();

  if (message) {
    const editor: EditorCaller = {
      id: caller.userId,
      name: caller.name,
      email: caller.email,
      workspaceId: caller.workspaceId,
      workflowId: input.id,
    };

    const known = yield* store.chatSession(input.id, caller.userId);

    if (!known) {
      const sessionId = yield* agent.startSession(editor, message);

      yield* store.saveChatSession({
        id: createId(ID_PREFIXES.workflow_chat),
        workspaceId: caller.workspaceId,
        workflowId: input.id,
        userId: caller.userId,
        sessionId,
      });
    }
  }

  return { txid };
});
