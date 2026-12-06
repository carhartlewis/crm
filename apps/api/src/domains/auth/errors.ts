import { Schema } from "effect";

/** better-auth, its storage or Google failed while signing someone in. */
export class AuthError extends Schema.TaggedError<AuthError>()("AuthError", {
  cause: Schema.Defect(),
}) {}
