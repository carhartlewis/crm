import { AgentUnavailable, Invalid } from "@comp/core/api";
import { ID_PREFIXES, isRecordId } from "@comp/core/ids";
import { Effect } from "effect";
import type { WorkflowAdminStore } from "./workflow-admin-store.ts";
import { definitionJson } from "./workflow-store.ts";
import {
  draftOf,
  UNTITLED_WORKFLOW,
  workflowDescriptionProblem,
  workflowNameProblem,
} from "./workflow-draft.ts";
import type { EditorCaller, WorkflowEditorAgent } from "./workflow-editor-agent.ts";

/**
 * Creating a workflow draft, shared by the `Workflows` service (New workflow) and
 * `comp__start_workflow`, which cannot depend on the engine. It holds no rights checks: any member
 * creates a workspace workflow.
 */

export const agentDown = () =>
  new AgentUnavailable({ message: "The workflow agent is not available right now." });

/** The wrapped store call: a store failure is logged and becomes a defect (500). */
export const call = <A>(label: string, fn: () => Promise<A>) =>
  Effect.tryPromise({ try: fn, catch: (cause) => cause }).pipe(
    Effect.tapError((cause) => Effect.logError(`workflows: ${label} failed`, cause)),
    Effect.orDie,
  );

export interface CreateDraftInput {
  readonly id: string;
  readonly name?: string | undefined;
  readonly description?: string | undefined;
  readonly message?: string | undefined;
}

/**
 * Creates an empty workspace draft and, with a message, starts the member's editor chat with it.
 * Used by the browser's New workflow and by `comp__start_workflow`. A retry with the same id by the
 * same member finds the draft and finishes starting its chat.
 */
export function createWorkflowDraft(
  deps: {
    readonly store: WorkflowAdminStore;
    readonly agent: WorkflowEditorAgent | null;
    readonly newId: (kind: "workflow_chat") => string;
  },
  caller: {
    readonly userId: string;
    readonly workspaceId: string;
    readonly name: string;
    readonly email: string;
  },
  input: CreateDraftInput,
): Effect.Effect<{ readonly txid: number }, Invalid | AgentUnavailable> {
  return Effect.gen(function* () {
    if (!isRecordId(ID_PREFIXES.workflow, input.id))
      return yield* new Invalid({ message: "That workflow id is not valid." });

    const name = input.name?.trim() || UNTITLED_WORKFLOW;
    const description = input.description?.trim() ?? "";
    const problem = workflowNameProblem(name) ?? workflowDescriptionProblem(description);

    if (problem) return yield* new Invalid({ message: problem });

    const created = yield* call("create", () =>
      deps.store.createWorkflow({
        id: input.id,
        workspaceId: caller.workspaceId,
        name,
        description,
        draftDefinition: definitionJson(draftOf(null)),
        createdBy: caller.userId,
      }),
    );

    let txid = created.txid;

    if (!created.created) {
      const existing = yield* call("create", () =>
        deps.store.workflow(caller.workspaceId, input.id),
      );

      if (existing?.createdBy !== caller.userId)
        return yield* new Invalid({ message: "That workflow id is already used." });

      // A write the shape will show, so the client's txid arrives.
      txid = (yield* call("create", () =>
        deps.store.updateWorkflow(caller.workspaceId, input.id, { name: existing.name }),
      )).txid;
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

      const known = yield* call("chat", () => deps.store.chatSession(input.id, caller.userId));

      if (!known) {
        if (!deps.agent) return yield* agentDown();

        const agent = deps.agent;

        const sessionId = yield* Effect.tryPromise({
          try: () => agent.startSession(editor, message),
          catch: () => agentDown(),
        });

        yield* call("chat", () =>
          deps.store.saveChatSession({
            id: deps.newId("workflow_chat"),
            workspaceId: caller.workspaceId,
            workflowId: input.id,
            userId: caller.userId,
            sessionId,
          }),
        );
      }
    }

    return { txid };
  });
}
