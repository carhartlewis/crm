import { Schema } from "effect";

/** The exchange rates service could not be reached, or answered with an error. */
export class RatesUnavailable extends Schema.TaggedError<RatesUnavailable>()("RatesUnavailable", {
  cause: Schema.Defect(),
}) {}
