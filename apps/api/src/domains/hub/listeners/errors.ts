/** The failures of the listeners' own adapters (ADR 0062). */
import { Schema } from "effect";

/** The model behind the AI Gateway could not be reached to read a report; the delivery retries. */
export class ReaderUnavailable extends Schema.TaggedError<ReaderUnavailable>()(
  "ReaderUnavailable",
  { message: Schema.String },
) {}

/** The model behind the AI Gateway could not be reached to name a task; the delivery retries. */
export class WordsUnavailable extends Schema.TaggedError<WordsUnavailable>()("WordsUnavailable", {
  message: Schema.String,
}) {}
