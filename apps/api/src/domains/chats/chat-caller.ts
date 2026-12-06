/** Who a chat request acts for, and the headers and responses of the agent proxy (ADR 0018). */

/** The person a chat request acts for, as the agent's `compProxy` auth reads them. */
export interface AgentCaller {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  /**
   * The chat's workspace. The agent signs it into the tokens it uses for connections, skills
   * and memory, so they act in this workspace (ADR 0018).
   */
  readonly workspaceId?: string | null;
  /** The chat's permission mode (ADR 0019); the agent decides each tool call with it. */
  readonly permissionMode?: string;
  /** The record the chat is about (ADR 0024); the agent reads it before each turn. */
  readonly record?: { readonly kind: string; readonly id: string };
  /**
   * `workflow` for an agent step's session, which the workflow engine started (spec 4.3); usage is
   * filed under it.
   */
  readonly origin?: "workflow";
  /** The agent step a workflow session runs; the agent reports it back when the turn ends. */
  readonly workflowStep?: {
    readonly runId: string;
    readonly nodeKey: string;
    /** The `each` item, or null for a plain agent step. */
    readonly itemIndex: number | null;
  };
}

/** The part of a WebSocket the relay proxy uses. */
export type AgentSocket = Pick<WebSocket, "send" | "close" | "addEventListener" | "readyState">;

/** Headers the agent's `compProxy` auth trusts, because only the API knows the secret. */
export interface CallerHeaders {
  authorization: string;
  "x-comp-user-id"?: string;
  "x-comp-user-name"?: string;
  "x-comp-user-email"?: string;
  "x-comp-workspace-id"?: string;
  "x-comp-permission-mode"?: string;
  "x-comp-record-kind"?: string;
  "x-comp-record-id"?: string;
  "x-comp-origin"?: string;
  "x-comp-workflow-run"?: string;
  "x-comp-workflow-node"?: string;
  "x-comp-workflow-item"?: string;
}

export function callerHeaders(secret: string, caller: AgentCaller | null) {
  const headers: CallerHeaders = { authorization: `Bearer ${secret}` };

  if (caller) {
    headers["x-comp-user-id"] = caller.id;
    // Header values are Latin-1; names can be anything, so they travel URI-encoded.
    headers["x-comp-user-name"] = encodeURIComponent(caller.name);
    headers["x-comp-user-email"] = encodeURIComponent(caller.email);

    if (caller.workspaceId) headers["x-comp-workspace-id"] = caller.workspaceId;

    if (caller.permissionMode) headers["x-comp-permission-mode"] = caller.permissionMode;

    if (caller.record) {
      headers["x-comp-record-kind"] = caller.record.kind;
      headers["x-comp-record-id"] = caller.record.id;
    }

    if (caller.origin) headers["x-comp-origin"] = caller.origin;

    if (caller.workflowStep) {
      headers["x-comp-workflow-run"] = caller.workflowStep.runId;
      headers["x-comp-workflow-node"] = caller.workflowStep.nodeKey;

      if (caller.workflowStep.itemIndex !== null)
        headers["x-comp-workflow-item"] = String(caller.workflowStep.itemIndex);
    }
  }

  return { ...headers };
}

/** Request headers kept on a forwarded request; cookies and the browser's auth never reach eve. */
export const FORWARDED_REQUEST_HEADERS = ["accept", "content-type", "last-event-id"];

/** Response headers kept: eve's protocol headers, the content type and the cache rule. */
const keepResponseHeader = (name: string) =>
  name.startsWith("x-eve-") || name === "content-type" || name === "cache-control";

/** The response the browser gets: eve's status and streamed body, with only eve's headers. */
export function proxiedResponse(upstream: Response) {
  const headers = new Headers({ "cache-control": "no-store" });

  for (const [name, value] of upstream.headers) {
    if (keepResponseHeader(name)) headers.set(name, value);
  }

  headers.set("vary", "Cookie");

  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers,
  });
}
