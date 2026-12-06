/** The browser evidence domain's own failures (ADR 0058, ADR 0062). */
import { Schema } from "effect";

/** A capture that could not be stored: the reason is safe to show. */
export class CaptureRefused extends Schema.TaggedError<CaptureRefused>()("CaptureRefused", {
  message: Schema.String,
}) {}

/** No pending or finished desktop capture job with that id for the device's member. */
export class DesktopJobNotFound extends Schema.TaggedError<DesktopJobNotFound>()(
  "DesktopJobNotFound",
  { message: Schema.String },
) {}

/** A call to the capture sandbox failed: the runner turns it into a failed run. */
export class SandboxFailed extends Schema.TaggedError<SandboxFailed>()("SandboxFailed", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

/** pdf-lib could not stamp the PNG: it is not one it can read. */
export class StampFailed extends Schema.TaggedError<StampFailed>()("StampFailed", {
  cause: Schema.Defect(),
}) {}

/** The caller is not (or no longer) a member of the workspace a capture would go to. */
export class NotWorkspaceMember extends Schema.TaggedError<NotWorkspaceMember>()(
  "NotWorkspaceMember",
  { message: Schema.String },
) {}
