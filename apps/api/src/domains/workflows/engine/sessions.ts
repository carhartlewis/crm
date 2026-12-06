import type { JsonObject, JsonValue } from "@comp/workflows/json";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { AppConfig } from "../../../config.ts";
import type { AgentCaller } from "../../chats/chat-agent.ts";
import { eveAgentSessions } from "./sessions-adapter.ts";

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

/** The agent refused or did not answer a session call. */
export class AgentSessionError extends Schema.TaggedError<AgentSessionError>()(
  "AgentSessionError",
  { message: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {}

export interface AgentSessionsService {
  /** Starts the session with its first message; the session id. eve starts each operation id once. */
  readonly start: (
    caller: AgentCaller,
    message: string,
    operationId: string,
    outputSchema: JsonObject,
  ) => Effect.Effect<string, AgentSessionError>;
  readonly read: (
    caller: AgentCaller,
    sessionId: string,
  ) => Effect.Effect<SessionOutcome, AgentSessionError>;
  /**
   * Ends a session the engine gave up on (its lease passed while the turn still ran, or it waits
   * for an answer nobody gives), so it stops working on the record beside a retry.
   */
  readonly end: (
    caller: AgentCaller | null,
    sessionId: string,
    reason: string,
  ) => Effect.Effect<void, AgentSessionError>;
}

const agentOff = new AgentSessionError({ message: "The agent is not set up on this server." });

/** Sessions for a server with no agent secret: every call fails. */
const offSessions: AgentSessionsService = {
  start: () => Effect.fail(agentOff),
  read: () => Effect.fail(agentOff),
  end: () => Effect.fail(agentOff),
};

export class AgentSessions extends Context.Service<AgentSessions, AgentSessionsService>()(
  "@comp/api/workflows/AgentSessions",
) {
  /** The `comp` agent at `AGENT_URL` with the proxy secret; without the secret, every call fails. */
  static readonly layer = Layer.effect(
    AgentSessions,
    Effect.gen(function* () {
      const config = yield* AppConfig;

      return Option.match(config.agentProxySecret, {
        onNone: () => offSessions,
        onSome: (secret) => eveAgentSessions(config.agentUrl, Redacted.value(secret)),
      });
    }),
  );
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

export const decodeSessionEvent = Schema.decodeUnknownOption(SessionEvent);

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
