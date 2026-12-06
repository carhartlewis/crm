import { Schema } from "effect";

/** PostgreSQL text cannot hold a NUL byte: refuse it as `Invalid`, not a failed write. */
export const NO_NUL = /^[^\0]*$/;

/** Text the agent reports: trimmed by the agent, 1 to `max` characters, no NUL. */
export const agentText = (max: number) =>
  Schema.String.check(Schema.isBetweenLength(1, max), Schema.isPattern(NO_NUL));
