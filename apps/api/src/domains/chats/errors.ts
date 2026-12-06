import { Schema } from "effect";

/** A call to the eve agent failed: it is down, slow, or no longer knows the session. */
export class ChatAgentError extends Schema.TaggedError<ChatAgentError>()("ChatAgentError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

/** Jev, the decision model behind the AI Gateway, gave no answer. */
export class JevUnavailable extends Schema.TaggedError<JevUnavailable>()("JevUnavailable", {
  cause: Schema.Defect(),
}) {}
