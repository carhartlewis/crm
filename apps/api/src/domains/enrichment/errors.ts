import { Schema } from "effect";

/** The caller is not a member of the workspace their token names. */
export class NotAMember extends Schema.TaggedError<NotAMember>()("NotAMember", {
  message: Schema.String,
}) {}
