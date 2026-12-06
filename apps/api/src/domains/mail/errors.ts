import { Schema } from "effect";

/** Google could not give a mailbox's tokens; the mail endpoints answer 503 and the client retries. */
export class MailUnavailable extends Schema.TaggedError<MailUnavailable>()("MailUnavailable", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}
