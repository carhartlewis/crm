import { Schema } from "effect";

/** A tool refuses the call before it reaches a service; `run` answers the message. */
export class ToolRefused extends Schema.TaggedError<ToolRefused>()("ToolRefused", {
  message: Schema.String,
}) {}
