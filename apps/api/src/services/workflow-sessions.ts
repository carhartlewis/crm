import type { JsonObject, JsonValue } from "@comp/workflows/json";
import { Option, Schema } from "effect";
import { Client } from "eve/client";
import { type AgentCaller, callerHeaders, startAgentSession } from "./chat-agent.ts";

/**
 * Agent steps (spec 4.3): the engine starts a `comp` agent session for the step and returns at
 * once. When the turn ends, the agent's `workflow-settle` hook tells the API, and the API reads
 * the turn's typed result here. The reaper reads it too when the hook was lost (spec 5.3).
 */

/** How a session's newest turn stands. */
export type SessionOutcome =
  /** The turn ended: `completed`, `failed` or `cancelled`, and its typed result when it gave one. */
  | { readonly turn: "settled"; readonly outcome: string; readonly result: JsonValue | undefined }
  /** The turn waits for an answer (an approval or a question) that nobody will give. */
  | { readonly turn: "paused" }
  /** The turn is still working, or has not started. */
  | { readonly turn: "running" }
  /** The session ended without a settled turn. */
  | { readonly turn: "ended"; readonly outcome: string };

export interface AgentSessions {
  /** Starts the session with its first message; the session id. eve starts each operation id once. */
  start(
    caller: AgentCaller,
    message: string,
    operationId: string,
    outputSchema: JsonObject,
  ): Promise<string>;
  read(caller: AgentCaller, sessionId: string): Promise<SessionOutcome>;
  /**
   * Ends a session the engine gave up on (its lease passed while the turn still ran, or it waits
   * for an answer nobody gives), so it stops working on the record beside a retry.
   */
  end(caller: AgentCaller | null, sessionId: string, reason: string): Promise<void>;
}

/** The parts of a stream event the outcome reads. */
const SessionEvent = Schema.Struct({
  type: Schema.String,
  data: Schema.optional(
    Schema.Struct({
      outcome: Schema.optional(Schema.String),
      kind: Schema.optional(Schema.String),
      value: Schema.optional(Schema.Json),
    }),
  ),
});

export type SessionEvent = typeof SessionEvent.Type;

const decodeEvent = Schema.decodeUnknownOption(SessionEvent);

/**
 * How the newest turn of a session stands, from its recorded events. The result is the newest
 * `content.completed` part of kind `result` after that turn started.
 */
export function sessionOutcome(events: readonly SessionEvent[]): SessionOutcome {
  let state: SessionOutcome = { turn: "running" };
  let result: JsonValue | undefined;

  for (const event of events) {
    const outcome = event.data?.outcome ?? "failed";

    if (event.type === "turn.started") {
      state = { turn: "running" };
      result = undefined;
    } else if (event.type === "content.completed" && event.data?.kind === "result") {
      result = event.data.value;
    } else if (event.type === "turn.paused") {
      state = { turn: "paused" };
    } else if (event.type === "turn.settled") {
      state = { turn: "settled", outcome, result };
    } else if (event.type === "session.ended" && state.turn !== "settled") {
      state = { turn: "ended", outcome };
    }
  }

  return state;
}

/** The `comp` agent at `agentUrl`, called with the shared proxy secret. */
export function eveAgentSessions(agentUrl: URL, secret: string): AgentSessions {
  return {
    start: (caller, message, operationId, outputSchema) =>
      startAgentSession(agentUrl, secret, caller, message, operationId, outputSchema),
    read: async (caller, sessionId) => {
      const client = new Client({ baseUrl: agentUrl.href, headers: callerHeaders(secret, caller) });
      const events: SessionEvent[] = [];

      for await (const event of client.sessions.attach(sessionId).stream({ follow: false })) {
        const decoded = Option.getOrNull(decodeEvent(event));

        if (decoded) events.push(decoded);
      }

      return sessionOutcome(events);
    },
    end: async (caller, sessionId, reason) => {
      const client = new Client({ baseUrl: agentUrl.href, headers: callerHeaders(secret, caller) });

      await client.sessions.attach(sessionId).end({ reason });
    },
  };
}
