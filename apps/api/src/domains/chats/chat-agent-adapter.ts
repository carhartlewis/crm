/** The eve adapter of `ChatAgent` (ADR 0018, 0062): each call to the agent is one named effect. */
import type { JsonObject } from "@comp/workflows/json";
import { Effect, Option, Schema } from "effect";
import { Client } from "eve/client";
import { agentRoute } from "../../platform/agent-route.ts";
import type { ChatAgentService } from "./chat-agent.ts";
import {
  type AgentCaller,
  callerHeaders,
  FORWARDED_REQUEST_HEADERS,
  proxiedResponse,
} from "./chat-caller.ts";
import { ChatAgentError } from "./errors.ts";

const agentCall = <A>(operation: string, call: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({
    try: call,
    catch: (cause) => new ChatAgentError({ operation, cause }),
  });

/** The eve agent at `agentUrl`, called with the shared proxy secret. */
export function eveChatAgent(agentUrl: URL, secret: string): ChatAgentService {
  const clientFor = (caller: AgentCaller | null) =>
    new Client({ baseUrl: agentUrl.href, headers: callerHeaders(secret, caller) });

  return {
    createSession: (caller) =>
      agentCall(
        "agent.createSession",
        async () => (await clientFor(caller).sessions.create()).session.id,
      ),

    readEvents: (caller, sessionId, startIndex) =>
      agentCall("agent.readEvents", async (signal) => {
        const session = clientFor(caller).sessions.attach(sessionId, { streamIndex: startIndex });
        const events: unknown[] = [];

        // An interrupted read (a timeout, a closed request) stops the stream, not only the wait.
        for await (const event of session.stream({ follow: false, signal })) events.push(event);

        return { events, streamIndex: session.state.streamIndex };
      }),

    endSession: (sessionId) =>
      agentCall("agent.endSession", async () => {
        await clientFor(null).sessions.attach(sessionId).end({ reason: "chat deleted" });
      }),

    forward: (caller, path, request) =>
      agentCall("agent.forward", async () => {
        const source = new URL(request.url);
        const target = agentRoute(agentUrl, path + source.search);
        const headers = new Headers(callerHeaders(secret, caller));

        for (const name of FORWARDED_REQUEST_HEADERS) {
          const value = request.headers.get(name);

          if (value !== null) headers.set(name, value);
        }

        const upstream = await fetch(target, {
          method: request.method,
          headers,
          // Messages and controls are small JSON bodies; only the response streams.
          body:
            request.method === "GET" || request.method === "HEAD"
              ? undefined
              : await request.arrayBuffer(),
          redirect: "manual",
          signal: request.signal,
        });

        return proxiedResponse(upstream);
      }),

    socket: (caller, path) =>
      Effect.sync(() => {
        const target = agentRoute(agentUrl, path);
        target.protocol = target.protocol === "https:" ? "wss:" : "ws:";

        return new WebSocket(target, { headers: { ...callerHeaders(secret, caller) } });
      }),
  };
}

/**
 * Starts a session on the agent with its first message and returns its id at once; the turn runs
 * on the agent. `operationId` makes a retry start it only once (eve's create-once key), and
 * `outputSchema` asks the turn for a typed result (an agent step's `returns`, spec 4.3).
 */
export async function startAgentSession(
  agentUrl: URL,
  secret: string,
  caller: AgentCaller,
  message: string,
  operationId: string,
  outputSchema?: JsonObject,
): Promise<string> {
  const headers = new Headers(callerHeaders(secret, caller));

  headers.set("content-type", "application/json");

  const response = await fetch(agentRoute(agentUrl, "/eve/v1/session"), {
    method: "POST",
    headers,
    body: JSON.stringify(
      outputSchema ? { message, operationId, outputSchema } : { message, operationId },
    ),
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) throw new Error(`agent refused the session: ${response.status}`);

  const body: unknown = await response.json().catch(() => null);

  return Option.match(decodeStarted(body), {
    onNone: () => {
      throw new Error("agent started a session without an id");
    },
    onSome: (started) => started.sessionId,
  });
}

/** What eve answers when it creates a session. */
const decodeStarted = Schema.decodeUnknownOption(
  Schema.Struct({ sessionId: Schema.NonEmptyString }),
);
