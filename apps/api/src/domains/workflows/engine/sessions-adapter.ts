import { Effect, Option } from "effect";
import { Client } from "eve/client";
import { callerHeaders, startAgentSession } from "../../chats/chat-agent.ts";
import {
  AgentSessionError,
  type AgentSessionsService,
  decodeSessionEvent,
  type SessionEvent,
  sessionOutcome,
} from "./sessions.ts";

/** The eve adapter of `AgentSessions`: the `comp` agent's client, one named effect per call. */

const failure = (cause: unknown) =>
  new AgentSessionError({
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  });

/** The `comp` agent at `agentUrl`, called with the shared proxy secret. */
export function eveAgentSessions(agentUrl: URL, secret: string): AgentSessionsService {
  return {
    start: (caller, message, operationId, outputSchema) =>
      Effect.tryPromise({
        try: () => startAgentSession(agentUrl, secret, caller, message, operationId, outputSchema),
        catch: failure,
      }).pipe(Effect.withSpan("AgentSessions.start")),
    read: (caller, sessionId) =>
      Effect.tryPromise({
        try: async () => {
          const client = new Client({
            baseUrl: agentUrl.href,
            headers: callerHeaders(secret, caller),
          });

          const events: SessionEvent[] = [];

          for await (const event of client.sessions.attach(sessionId).stream({ follow: false })) {
            const decoded = Option.getOrNull(decodeSessionEvent(event));

            if (decoded) events.push(decoded);
          }

          return sessionOutcome(events);
        },
        catch: failure,
      }).pipe(Effect.withSpan("AgentSessions.read")),
    end: (caller, sessionId, reason) =>
      Effect.tryPromise({
        try: async () => {
          const client = new Client({
            baseUrl: agentUrl.href,
            headers: callerHeaders(secret, caller),
          });

          await client.sessions.attach(sessionId).end({ reason });
        },
        catch: failure,
      }).pipe(Effect.withSpan("AgentSessions.end")),
  };
}
