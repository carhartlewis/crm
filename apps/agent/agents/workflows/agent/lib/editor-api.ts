import { mintAgentToken } from "@comp/core/auth/agent-token";
import { type SessionCallers, turnCaller, type WorkflowCaller } from "./caller.ts";
import { createWorkflowApi, type Fetch, type WorkflowApi } from "./workflow-api.ts";

/** The Comp AI API origin the agent calls. */
export const apiUrl = process.env["COMP_API_URL"] ?? "http://localhost:3001";

/** What the editor's tokens say runs the turn (ADR 0027): the workflow chat, not a Comp AI chat. */
export const EDITOR_ORIGIN = "workflow-editor";

/** Thrown when a turn has no member, workspace and workflow from the API's proxy. */
export class NoWorkflowError extends Error {
  override readonly name = "NoWorkflowError";

  constructor() {
    super("This chat is not bound to this workflow. Open the chat from the workflow's own page.");
  }
}

export interface EditorApiOptions {
  readonly secret?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly fetch?: Fetch | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly now?: (() => number) | undefined;
}

/**
 * A `comp1.` token for the member, the chat's workspace and its one workflow, signed with the
 * secret the agent shares with the API (ADR 0018). The API refuses the token on any other
 * workflow's routes, and checks the member's rights on this one every call.
 */
export async function editorToken(
  caller: WorkflowCaller,
  secret: string | undefined,
  now: number = Date.now(),
) {
  if (!secret) throw new Error("AGENT_PROXY_SECRET is not set, so Comp AI cannot be called.");

  return mintAgentToken(
    secret,
    {
      userId: caller.userId,
      workspaceId: caller.workspaceId,
      origin: EDITOR_ORIGIN,
      record: { kind: "workflow", id: caller.workflowId },
    },
    now,
  );
}

/** The API client for the turn's caller and its one workflow. */
export function apiForCaller(caller: WorkflowCaller, options: EditorApiOptions = {}): WorkflowApi {
  const secret = options.secret ?? process.env["AGENT_PROXY_SECRET"];

  return createWorkflowApi({
    baseUrl: options.baseUrl ?? apiUrl,
    workflowId: caller.workflowId,
    token: () => editorToken(caller, secret, options.now?.()),
    fetch: options.fetch,
    signal: options.signal,
  });
}

/** What a tool or policy needs from eve's context: the verified caller of the turn. */
export interface TurnAuth {
  readonly session: { readonly auth: SessionCallers };
  readonly abortSignal?: AbortSignal;
}

/**
 * The API client for a turn. The member, the workspace and the workflow come only from the
 * caller the API's proxy sent, never from the model, and the workflow must be the one the
 * session started with.
 * @throws NoWorkflowError when the turn has no such caller.
 */
export function apiForTurn(ctx: TurnAuth, options: EditorApiOptions = {}): WorkflowApi {
  const caller = turnCaller(ctx.session.auth);

  if (!caller) throw new NoWorkflowError();

  return apiForCaller(caller, { ...options, signal: options.signal ?? ctx.abortSignal });
}
