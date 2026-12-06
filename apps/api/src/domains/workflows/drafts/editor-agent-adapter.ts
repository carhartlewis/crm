import { AgentUnavailable } from "@comp/core/api";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { AppConfig } from "../../../config.ts";
import type { EditorCaller } from "../workflow-editor-agent.ts";
import {
  eveWorkflowEditorAgent,
  type WorkflowEditorAgent,
} from "../workflow-editor-agent-adapter.ts";

/**
 * The `workflows` eve agent's chat beside a workflow (spec 6), as the `Workflows` service and the
 * draft tools call it. Every call fails with `AgentUnavailable` when the agent is down or the API
 * has no agent secret. Tests provide a fake with `Layer.succeed(EditorAgent, ...)`.
 */

export const agentDown = () =>
  new AgentUnavailable({ message: "The workflow agent is not available right now." });

/** A chat session's events after a cursor, and the cursor after them. */
export interface EditorEvents {
  readonly events: readonly unknown[];
  readonly streamIndex: number;
  /** The session ended (its idle timeout) or expired: it takes no more messages. */
  readonly ended?: boolean;
}

export interface EditorAgentService {
  /** Creates the member's session, with their first message when there is one; its id. */
  readonly startSession: (
    caller: EditorCaller,
    message: string | null,
  ) => Effect.Effect<string, AgentUnavailable>;
  readonly readEvents: (
    caller: EditorCaller,
    sessionId: string,
    startIndex: number,
  ) => Effect.Effect<EditorEvents, AgentUnavailable>;
  /** Forwards a browser request to `path` on the agent, as the caller. */
  readonly forward: (
    caller: EditorCaller,
    path: string,
    request: Request,
  ) => Effect.Effect<Response, AgentUnavailable>;
}

/** The service over an agent client; every call refused when there is none. */
export function editorAgentOf(agent: WorkflowEditorAgent | null): EditorAgentService {
  if (!agent) {
    const down = () => Effect.fail(agentDown());

    return { startSession: down, readEvents: down, forward: down };
  }

  return {
    startSession: (caller, message) =>
      Effect.tryPromise({
        try: () => agent.startSession(caller, message),
        catch: () => agentDown(),
      }),
    readEvents: (caller, sessionId, startIndex) =>
      Effect.tryPromise({
        try: () => agent.readEvents(caller, sessionId, startIndex),
        catch: () => agentDown(),
      }),
    forward: (caller, path, request) =>
      Effect.tryPromise({
        try: () => agent.forward(caller, path, request),
        catch: () => agentDown(),
      }),
  };
}

export class EditorAgent extends Context.Service<EditorAgent, EditorAgentService>()(
  "@comp/api/workflows/EditorAgent",
) {
  /** The agent at WORKFLOWS_AGENT_URL with the proxy secret; refused without the secret. */
  static readonly layer = Layer.effect(
    EditorAgent,
    Effect.gen(function* () {
      const config = yield* AppConfig;

      return EditorAgent.of(
        editorAgentOf(
          Option.match(config.agentProxySecret, {
            onNone: () => null,
            onSome: (secret) =>
              eveWorkflowEditorAgent(config.workflowsAgentUrl, Redacted.value(secret)),
          }),
        ),
      );
    }),
  );
}
