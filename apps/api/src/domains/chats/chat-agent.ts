/**
 * The port for the eve agent (ADR 0018, 0062): what the chats service asks of it. Null when the
 * API has no proxy secret, because the agent would refuse every call. `chat-agent-adapter.ts`
 * calls eve; tests provide a fake with `Layer.succeed`.
 */
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { AppConfig } from "../../config.ts";
import { eveChatAgent } from "./chat-agent-adapter.ts";
import type { AgentCaller, AgentSocket } from "./chat-caller.ts";
import type { ChatAgentError } from "./errors.ts";

export type { AgentCaller, AgentSocket, CallerHeaders } from "./chat-caller.ts";

export { callerHeaders, proxiedResponse } from "./chat-caller.ts";

// Workflows start agent sessions themselves; the Promise call lives in the adapter.
export { startAgentSession } from "./chat-agent-adapter.ts";

type Call<A> = Effect.Effect<A, ChatAgentError>;

export interface ChatAgentService {
  /** Creates an idle session for the caller and returns its id. */
  readonly createSession: (caller: AgentCaller) => Call<string>;
  /** The events after `startIndex`, up to the stream's current end, and the cursor after them. */
  readonly readEvents: (
    caller: AgentCaller,
    sessionId: string,
    startIndex: number,
  ) => Call<{ readonly events: readonly unknown[]; readonly streamIndex: number }>;
  readonly endSession: (sessionId: string) => Call<void>;
  /** Forwards a browser request to `path` on the agent, as the caller. */
  readonly forward: (caller: AgentCaller, path: string, request: Request) => Call<Response>;
  /** Opens a WebSocket to `path` on the agent, as the caller. */
  readonly socket: (caller: AgentCaller, path: string) => Effect.Effect<AgentSocket>;
}

export class ChatAgent extends Context.Service<ChatAgent, ChatAgentService | null>()(
  "@comp/api/chats/ChatAgent",
) {
  /** The eve agent at `AGENT_URL`; null without `AGENT_PROXY_SECRET`. */
  static readonly layer = Layer.effect(
    ChatAgent,
    Effect.gen(function* () {
      const config = yield* AppConfig;

      return Option.match(config.agentProxySecret, {
        onNone: () => null,
        onSome: (secret) => eveChatAgent(config.agentUrl, Redacted.value(secret)),
      });
    }),
  );
}
