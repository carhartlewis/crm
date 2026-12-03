import { ID_PREFIXES, isRecordId } from "@comp/core/ids";
import { Option, Schema } from "effect";
import type { AuthFn } from "eve/channels/auth";
import type { SessionAuthContext } from "eve/context";
import { compProxy } from "../../../../shared/comp-auth.ts";

/**
 * Who a workflow chat acts for (spec 6). The API's `/api/workflows/:id/agent/*` proxy checks the
 * member and that they may read the workflow, then forwards with `AGENT_PROXY_SECRET`, the
 * member in `x-comp-user-*` headers and the workflow in `x-comp-workflow-id`. The workflow comes
 * only from that header, never from the model: no tool takes a workflow ID.
 */

/** The header the API's browser proxy sets to the chat's workflow. */
export const WORKFLOW_HEADER = "x-comp-workflow-id";

/**
 * `compProxy`, plus the chat's workflow as the `workflowId` attribute. A request with no valid
 * workflow header keeps the member but gets no workflow, so every tool refuses it.
 */
export function workflowProxy(secret: string | undefined): AuthFn<Request> {
  const base = compProxy(secret);

  return async (request) => {
    const auth = await base(request);

    if (auth?.principalType !== "user") return auth;

    const workflowId = request.headers.get(WORKFLOW_HEADER) ?? "";

    if (!isRecordId(ID_PREFIXES.workflow, workflowId)) return auth;

    return { ...auth, attributes: { ...auth.attributes, workflowId } };
  };
}

/** The member, their workspace and the one workflow a chat is bound to. */
export interface WorkflowCaller {
  readonly userId: string;
  readonly workspaceId: string;
  readonly workflowId: string;
}

const CallerAttributes = Schema.Struct({
  workspaceId: Schema.NonEmptyString,
  workflowId: Schema.String.check(
    Schema.makeFilter((id: string) => isRecordId(ID_PREFIXES.workflow, id) || "not a workflow ID"),
  ),
});

const decodeAttributes = Schema.decodeUnknownOption(CallerAttributes);

/** The caller of a turn; null for service, local-dev and anonymous callers, or with no workflow. */
export function workflowCaller(auth: SessionAuthContext | null | undefined): WorkflowCaller | null {
  if (auth?.principalType !== "user") return null;

  return Option.match(decodeAttributes(auth.attributes), {
    onNone: () => null,
    onSome: ({ workspaceId, workflowId }) => ({
      userId: auth.principalId,
      workspaceId,
      workflowId,
    }),
  });
}

/** The two callers eve keeps for a session: who runs this turn and who started the session. */
export interface SessionCallers {
  readonly current: SessionAuthContext | null | undefined;
  readonly initiator?: SessionAuthContext | null | undefined;
}

/**
 * The caller of a turn, held to the workflow the session started with. A chat is bound to one
 * workflow (spec 6): when a later turn names another workflow (a session ID used through another
 * workflow's proxy), its history describes the wrong graph, so the turn gets no caller and every
 * tool refuses. A session that eve started with no user caller keeps the turn's own workflow.
 */
export function turnCaller(auth: SessionCallers): WorkflowCaller | null {
  const caller = workflowCaller(auth.current);

  if (!caller) return null;

  const first = auth.initiator ?? null;

  if (first?.principalType !== "user") return caller;

  const bound = workflowCaller(first);

  return bound?.workflowId === caller.workflowId && bound.workspaceId === caller.workspaceId
    ? caller
    : null;
}
