import { Schema } from "effect";

/**
 * The scans' own failures (spec 9.1.5, ADR 0057, ADR 0062). None crosses HTTP: Scan now answers
 * with `Invalid` from `@comp/core/api`.
 */

/** Why a run failed, as the scan's fixed error code. The message never holds a secret. */
export class ScanRunnerError extends Schema.TaggedError<ScanRunnerError>()("ScanRunnerError", {
  code: Schema.Literals(["scanner_unavailable", "timeout", "output_invalid", "internal"]),
  message: Schema.String,
  /** What the sandbox threw, for the log only: it never reaches the scan's row. */
  cause: Schema.optional(Schema.Defect()),
}) {}

/** Why a scan's output cannot be imported. */
export class ScanOutputInvalid extends Schema.TaggedError<ScanOutputInvalid>()(
  "ScanOutputInvalid",
  { message: Schema.String },
) {}

/** What Scan now says while the scan check is paused. */
export const SCANS_PAUSED_MESSAGE = "Vendor scans are paused in Workflows.";

/** The workspace's scan check is paused in Workflows (ADR 0057): no scan starts. */
export class ScansPaused extends Schema.TaggedError<ScansPaused>()("ScansPaused", {
  message: Schema.String,
}) {}

/** No scan could be queued: the connection has none, or the scan check is paused. */
export class ScansUnavailable extends Schema.TaggedError<ScansUnavailable>()("ScansUnavailable", {
  message: Schema.String,
}) {}

/** The provider did not answer when the scan asked for credentials; the next scan runs on time. */
export class ScanSessionUnavailable extends Schema.TaggedError<ScanSessionUnavailable>()(
  "ScanSessionUnavailable",
  { message: Schema.String },
) {}
