import { Schema } from "effect";

/** No logo source answered for a company's website. */
export class LogoUnavailable extends Schema.TaggedError<LogoUnavailable>()("LogoUnavailable", {
  cause: Schema.Defect(),
}) {}
