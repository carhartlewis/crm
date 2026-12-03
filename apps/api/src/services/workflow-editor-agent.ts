import { Option, Schema } from "effect";
import { Client, ClientError } from "eve/client";
import { agentRoute } from "./agent-route.ts";
import { type AgentCaller, callerHeaders, proxiedResponse } from "./chat-agent.ts";

/**
 * The `workflows` eve agent's chat beside a workflow (spec 6). The API forwards a member's
 * requests with the proxy secret and the caller headers, plus `x-comp-workflow-id`: the agent's
 * tools read the workflow from that header, never from the model. Tests inject a fake.
 */

/** The member a request acts for, and the workflow their chat is about. */
export interface EditorCaller extends AgentCaller {
  readonly workspaceId: string;
  readonly workflowId: string;
}

export interface WorkflowEditorAgent {
  /** Creates the member's session, with their first message when there is one, and returns its id. */
  startSession(caller: EditorCaller, message: string | null): Promise<string>;
  /**
   * The events after `startIndex`, up to the stream's current end, and the cursor after them.
   * `ended` when the session ended (its idle timeout) or expired: it takes no more messages.
   */
  readEvents(
    caller: EditorCaller,
    sessionId: string,
    startIndex: number,
  ): Promise<{
    readonly events: readonly unknown[];
    readonly streamIndex: number;
    readonly ended?: boolean;
  }>;
  /** Forwards a browser request to `path` on the agent, as the caller. */
  forward(caller: EditorCaller, path: string, request: Request): Promise<Response>;
}

/** The caller headers with the workflow the chat is bound to. */
export function editorHeaders(secret: string, caller: EditorCaller) {
  return { ...callerHeaders(secret, caller), "x-comp-workflow-id": caller.workflowId };
}

/** Request headers kept on a forwarded request; cookies and the browser's auth never reach eve. */
const FORWARDED_REQUEST_HEADERS = ["accept", "content-type", "last-event-id"];

const decodeStarted = Schema.decodeUnknownOption(
  Schema.Struct({ sessionId: Schema.NonEmptyString }),
);

const SessionEnd = Schema.Struct({ type: Schema.Literal("session.ended") });

/** Whether a stream event is the session's end. */
export const isSessionEnd = Schema.is(SessionEnd);

/** The `workflows` agent at `agentUrl` (WORKFLOWS_AGENT_URL), called with the proxy secret. */
export function eveWorkflowEditorAgent(agentUrl: URL, secret: string): WorkflowEditorAgent {
  const clientFor = (caller: EditorCaller) =>
    new Client({ baseUrl: agentUrl.href, headers: editorHeaders(secret, caller) });

  return {
    startSession: async (caller, message) => {
      if (message === null)
        return (await clientFor(caller).sessions.create({ signal: AbortSignal.timeout(15_000) }))
          .session.id;

      const headers = new Headers(editorHeaders(secret, caller));

      headers.set("content-type", "application/json");

      const response = await fetch(agentRoute(agentUrl, "/eve/v1/session"), {
        method: "POST",
        headers,
        // The create-once key: a retried create starts one session for the workflow and member.
        body: JSON.stringify({
          message,
          operationId: `wfchat:${caller.workflowId}:${caller.id}`,
        }),
        signal: AbortSignal.timeout(15_000),
      });

      if (!response.ok) throw new Error(`agent refused the session: ${response.status}`);

      return Option.match(decodeStarted(await response.json().catch(() => null)), {
        onNone: () => {
          throw new Error("agent started a session without an id");
        },
        onSome: (started) => started.sessionId,
      });
    },

    readEvents: async (caller, sessionId, startIndex) => {
      const session = clientFor(caller).sessions.attach(sessionId, { streamIndex: startIndex });
      const events: unknown[] = [];

      try {
        for await (const event of session.stream({ follow: false })) events.push(event);
      } catch (cause) {
        // Its events were deleted when it ended: a new session takes its place.
        if (ClientError.is(cause) && (cause.code === "session_expired" || cause.status === 410))
          return { events: [], streamIndex: 0, ended: true };

        throw cause;
      }

      return { events, streamIndex: session.state.streamIndex, ended: events.some(isSessionEnd) };
    },

    forward: async (caller, path, request) => {
      const source = new URL(request.url);
      const headers = new Headers(editorHeaders(secret, caller));

      for (const name of FORWARDED_REQUEST_HEADERS) {
        const value = request.headers.get(name);

        if (value !== null) headers.set(name, value);
      }

      const upstream = await fetch(agentRoute(agentUrl, path + source.search), {
        method: request.method,
        headers,
        body:
          request.method === "GET" || request.method === "HEAD"
            ? undefined
            : await request.arrayBuffer(),
        redirect: "manual",
        signal: request.signal,
      });

      return proxiedResponse(upstream);
    },
  };
}
