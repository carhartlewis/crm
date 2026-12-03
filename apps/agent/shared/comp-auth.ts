import { timingSafeEqual } from "node:crypto";
import type { AuthFn } from "eve/channels/auth";
import type { SessionAuthContext } from "eve/context";

/**
 * Route auth for chats (ADR 0018). Browsers never reach the agent: the Comp AI API checks the
 * session and that the caller may see the chat, then forwards the request with the shared
 * secret and the caller in headers. eve has no access list per session, so accepting a cookie
 * here would let anyone who knew a session id read a chat that was later made private.
 */
/** What the API tells the agent about a chat's caller. */
type CallerAttributes = {
  name: string;
  email: string;
  workspaceId?: string;
  permissionMode?: string;
  /** The record a chat from a record sheet is about (ADR 0024). */
  recordKind?: string;
  recordId?: string;
  /** `workflow` for an agent step's session, which the workflow engine started (spec 4.3). */
  origin?: string;
  /** The agent step a workflow session runs, reported back when its turn ends. */
  workflowRun?: string;
  workflowNode?: string;
  /** The `each` item, as decimal text; absent for a plain agent step. */
  workflowItem?: string;
};

export function compProxy(secret: string | undefined): AuthFn<Request> {
  const expected =
    secret && secret.length >= 32 ? new TextEncoder().encode(`Bearer ${secret}`) : null;

  return async (request): Promise<SessionAuthContext | null> => {
    const sent = request.headers.get("authorization");

    if (!expected || sent === null) return null;

    const given = new TextEncoder().encode(sent);

    // Constant time: the comparison must not reveal how much of the secret matched.
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

    const id = request.headers.get("x-comp-user-id");

    // The API itself (ending a deleted chat's session) calls without a user.
    if (!id) {
      return {
        authenticator: "comp-proxy",
        principalType: "service",
        principalId: "comp-api",
        attributes: {},
      } satisfies SessionAuthContext;
    }

    const name = decodeURIComponent(request.headers.get("x-comp-user-name") ?? "");
    const email = decodeURIComponent(request.headers.get("x-comp-user-email") ?? "");
    // The chat's workspace: connections, skills and memory act in it (ADR 0018).
    const workspaceId = request.headers.get("x-comp-workspace-id") ?? "";
    // The chat's permission mode (ADR 0019): tool approvals read it each call.
    const permissionMode = request.headers.get("x-comp-permission-mode") ?? "";
    const attributes: CallerAttributes = { name, email };

    if (workspaceId) attributes.workspaceId = workspaceId;

    if (permissionMode) attributes.permissionMode = permissionMode;

    const recordKind = request.headers.get("x-comp-record-kind") ?? "";
    const recordId = request.headers.get("x-comp-record-id") ?? "";

    if (recordKind && recordId) {
      attributes.recordKind = recordKind;
      attributes.recordId = recordId;
    }

    if (request.headers.get("x-comp-origin") === "workflow") {
      attributes.origin = "workflow";

      const run = request.headers.get("x-comp-workflow-run") ?? "";
      const node = request.headers.get("x-comp-workflow-node") ?? "";
      const item = request.headers.get("x-comp-workflow-item") ?? "";

      if (run && node) {
        attributes.workflowRun = run;
        attributes.workflowNode = node;

        if (item) attributes.workflowItem = item;
      }
    }

    return {
      authenticator: "comp-proxy",
      principalType: "user",
      principalId: id,
      subject: email,
      attributes,
    } satisfies SessionAuthContext;
  };
}
