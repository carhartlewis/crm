import {
  AgentUnavailable,
  Forbidden,
  NoActiveWorkspace,
  NotFound,
  WorkflowProblems,
} from "@comp/core/api";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { CompTools } from "../../domains/comp-tools/comp-tools.ts";
import { Connections } from "../../domains/connections/connections.ts";
import { editorAppTools } from "../../domains/workflows/workflow-app-tools.ts";
import { makeWorkflowTools, type ToolCaller } from "../../domains/workflows/workflow-tools.ts";
import {
  type WorkflowActor,
  type WorkflowFailure,
  Workflows,
} from "../../domains/workflows/workflows.ts";
import { AgentCaller } from "./agent-token.ts";
import { EditorForbidden, EditorInvalid, EditorNotFound, EditorUnavailable } from "./editor-api.ts";
import { InternalEditorApi } from "./internal-api.ts";

/** The agent-facing error: `{ message, code }`, plus `problems` when there are some. */
const editorFailure = (error: WorkflowFailure) => {
  const { message } = error;

  if (error instanceof WorkflowProblems)
    return error.locked === true
      ? new EditorForbidden({ message, code: "locked", problems: error.problems })
      : new EditorInvalid({ message, code: "invalid", problems: error.problems });

  if (error instanceof NotFound) return new EditorNotFound({ message, code: "not_found" });

  if (error instanceof Forbidden || error instanceof NoActiveWorkspace)
    return new EditorForbidden({ message, code: "forbidden" });

  if (error instanceof AgentUnavailable)
    return new EditorUnavailable({ message, code: "unavailable" });

  return new EditorInvalid({ message, code: "invalid" });
};

/** `?waitSeconds=` as a whole number of seconds; `Workflows.agentRun` holds at most its limit. */
const waitOf = (text: string | undefined) => {
  const seconds = Number.parseInt(text ?? "0", 10);

  return Number.isFinite(seconds) ? seconds : 0;
};

/** The member the token acts for, as the workflow service and the tools see them. */
const callerOf = Effect.map(AgentCaller, (principal) => ({
  who: {
    userId: principal.userId,
    activeWorkspaceId: principal.workspaceId,
  } satisfies WorkflowActor,
  caller: { userId: principal.userId, workspaceId: principal.workspaceId } satisfies ToolCaller,
}));

/** Runs `call` as the token's member; its typed errors become the agent's. */
const as = <A>(
  call: (who: WorkflowActor, caller: ToolCaller) => Effect.Effect<A, WorkflowFailure>,
) =>
  Effect.flatMap(callerOf, ({ who, caller }) =>
    call(who, caller).pipe(Effect.mapError(editorFailure)),
  );

/** The agent-facing contract (ADR 0038): the `workflows` agent's view of one workflow. */
export const WorkflowEditorHandlers = HttpApiBuilder.group(
  InternalEditorApi,
  "workflowEditor",
  Effect.fn(function* (handlers) {
    const workflows = yield* Workflows;
    const compTools = yield* CompTools;
    const connections = yield* Connections;

    const tools = makeWorkflowTools({
      comp: (caller) => compTools.toolsFor({ ...caller, origin: "workflow" }),
      // The workspace connections with tools, keyed by connection id (spec 9.1.4).
      apps: editorAppTools(connections),
    });

    /** Reading the tools needs the right to read the workflow. */
    const withTools = <A>(id: string, call: (caller: ToolCaller) => Effect.Effect<A>) =>
      as((who, caller) => Effect.andThen(workflows.access(who, id), call(caller)));

    return handlers
      .handle("get", ({ params }) =>
        as((who) => workflows.get(who, params.id)).pipe(
          Effect.map((detail) => ({
            id: detail.id,
            name: detail.name,
            description: detail.description,
            status: detail.status,
            system: detail.system,
            presetKey: detail.presetKey,
            canEdit: detail.canEdit,
            activeRevision: detail.activeRevision,
            draftDiffers: detail.draftDiffers,
            draftVersion: detail.draftVersion,
            draftRevision: detail.draftRevision,
            definition: detail.definition,
            problems: detail.problems,
          })),
        ),
      )
      .handle("step", ({ params }) => as((who) => workflows.stepCode(who, params.id, params.key)))
      .handle("draft", ({ params, payload }) =>
        as((who) => workflows.editDraft(who, params.id, payload.ops)).pipe(
          Effect.map((edit) => ({ ok: true, problems: edit.problems, txid: edit.txid })),
        ),
      )
      .handle("undo", ({ params }) =>
        as((who) => workflows.undoDraft(who, params.id)).pipe(
          Effect.map((undone) => ({ ok: true, txid: undone.txid })),
        ),
      )
      .handle("tools", ({ params }) =>
        withTools(params.id, (caller) =>
          Effect.map(tools.list(caller), (listed) => ({ tools: listed })),
        ),
      )
      .handle("sdkTypes", ({ params }) =>
        withTools(params.id, (caller) => Effect.sync(() => ({ dts: tools.sdkTypes(caller) }))),
      )
      .handle("tryTool", ({ params, payload }) =>
        withTools(params.id, (caller) =>
          tools.tryTool(caller, {
            tool: payload.tool,
            connectionId: payload.connectionId,
            input: payload.input ?? {},
          }),
        ),
      )
      .handle("preview", ({ params, payload }) =>
        as((who) => workflows.preview(who, params.id, payload?.input)).pipe(
          Effect.map((started) => ({ runId: started.runId })),
        ),
      )
      .handle("latestRun", ({ params, query }) =>
        as((who) =>
          workflows.agentRun(
            who,
            params.id,
            { latest: true, preview: query.preview === "1" },
            waitOf(query.waitSeconds),
          ),
        ),
      )
      .handle("run", ({ params, query }) =>
        as((who) =>
          workflows.agentRun(who, params.id, { runId: params.runId }, waitOf(query.waitSeconds)),
        ),
      )
      .handle("publish", ({ params, payload }) =>
        as((who) =>
          workflows.publish(who, params.id, payload.note, {
            draftVersion: payload.draftVersion,
            draftRevision: payload.draftRevision,
          }),
        ).pipe(Effect.map((published) => ({ revision: published.revision }))),
      )
      .handle("pause", ({ params }) =>
        as((who) => workflows.setStatus(who, params.id, "pause")).pipe(
          Effect.as({ status: "paused" as const }),
        ),
      )
      .handle("resume", ({ params }) =>
        as((who) => workflows.setStatus(who, params.id, "resume")).pipe(
          Effect.as({ status: "active" as const }),
        ),
      );
  }),
);
