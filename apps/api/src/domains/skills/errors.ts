import { Schema } from "effect";

/** skills.sh refused a skill: not a skills.sh id, not on skills.sh, or over the limits. */
export class SkillsShRefused extends Schema.TaggedError<SkillsShRefused>()("SkillsShRefused", {
  message: Schema.String,
}) {}

/** skills.sh, or the cache in front of it, could not be reached. */
export class SkillsShUnavailable extends Schema.TaggedError<SkillsShUnavailable>()(
  "SkillsShUnavailable",
  { operation: Schema.String, cause: Schema.Defect() },
) {}
