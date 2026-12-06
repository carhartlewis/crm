import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect, Schema } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import type { EnrichmentToolCaller } from "../enrichment/enrichment-tools.ts";
import { type AgentTool, answer, refuse, tool } from "./agent-tool.ts";
import type { CompDirectoryService } from "./comp-directory.ts";
import type { WorkflowDrafts } from "../workflows/workflow-drafts.ts";

/**
 * Starts a workflow draft whose editor chat opens with the member's request (spec 6). Answers the
 * draft's id, or why it could not start.
 */
export type StartWorkflow = (
  caller: { readonly userId: string; readonly workspaceId: string },
  input: { readonly name: string; readonly request: string },
) => Effect.Effect<
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly message: string }
>;

/** `comp__start_workflow`: the `comp` agent hands a "make a workflow that…" request on. */
export function startWorkflowTools(
  start: StartWorkflow,
  caller: EnrichmentToolCaller,
): AgentTool[] {
  return [
    tool(
      {
        name: "start_workflow",
        description:
          "Start a new workflow when the member asks for something that should run on its own: when an event happens (a company, contact or deal is created, a deal changes stage), on a schedule, or many times over. It creates a draft with the member's request as the first message of the workflow agent's chat, which writes, tests and publishes the steps with them. Nothing runs until they publish. The chat displays a named workflow chip and opens the editor. Confirm the draft briefly by name. Omit the workflow ID, path and link from your reply.",
        readOnly: false,
        input: Schema.Struct({
          name: Schema.String.annotate({
            description: "A short name for the workflow, such as Research new deals' contacts.",
          }),
          request: Schema.String.annotate({
            description: "The member's request in their own words, with every detail they gave.",
          }),
        }),
      },
      (input) =>
        start(caller, input).pipe(
          Effect.map((started) =>
            started.ok
              ? answer({
                  id: started.id,
                  note: "The workflow agent continues in the editor. Confirm the draft by name only. It runs once published.",
                })
              : refuse(started.message),
          ),
        ),
    ),
  ];
}

/** `StartWorkflow` over the directory and the draft creation: the member opens the chat. */
export const startWorkflowWith = (
  directory: Pick<CompDirectoryService, "members">,
  createDraft: WorkflowDrafts["Service"]["start"],
): StartWorkflow =>
  Effect.fn("CompTools.startWorkflow")(function* (
    caller: { readonly userId: string; readonly workspaceId: string },
    input: { readonly name: string; readonly request: string },
  ) {
    const members = yield* directory.members(caller.workspaceId);
    const member = members.find((row) => row.id === caller.userId);

    if (!member) return { ok: false as const, message: "You are not a member of this workspace." };

    const id = createId(ID_PREFIXES.workflow);

    return yield* createDraft(
      { ...caller, name: member.name, email: member.email },
      { id, name: input.name.slice(0, 120), message: input.request },
    ).pipe(
      Effect.as({ ok: true as const, id }),
      Effect.catch((error) => Effect.succeed({ ok: false as const, message: error.message })),
      Effect.catchDefect(() =>
        Effect.succeed({ ok: false as const, message: "The workflow could not be started." }),
      ),
    );
  }, dieOnStoreError);
