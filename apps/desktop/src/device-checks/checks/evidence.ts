import { Option, Schema } from "effect";
import {
  EVIDENCE_COMMAND_LIMIT,
  EVIDENCE_STDERR_LIMIT,
  EVIDENCE_STDOUT_LIMIT,
} from "../shared/constants.ts";
import type {
  CheckEvidence,
  CheckReason,
  CheckResult,
  CheckStatus,
  DeviceCheckType,
} from "../shared/types.ts";
import type { ExecOutcome } from "./exec.ts";

/**
 * How a check records what it ran and what it read.
 *
 * The API takes one command and one output per check, both bounded, so every check truncates
 * here rather than at the wire. Two checks read several values; they record one summary of what
 * they measured, which is the only way several commands can answer into one evidence row. A check
 * that measured nothing records no exit code, so a summary can never be read as a command that
 * succeeded.
 */

export function clamp(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) : text;
}

/**
 * What a check measured, before it becomes a result with evidence attached.
 *
 * A named contract rather than an inline object type, so every check's decision is the same
 * shape and a new status or reason is caught where it is produced.
 */
export interface CheckVerdict {
  readonly status: CheckStatus;
  readonly reason: CheckReason;
}

/**
 * The output the check measured, or a smaller shape that still proves the same result.
 *
 * The API stores at most EVIDENCE_STDOUT_LIMIT characters, and a document cut in half parses as
 * nothing, which turns a measured pass or fail into unknown on the server. A check whose output
 * can be long passes the part its rule reads instead, so the evidence stays valid and small.
 */
export function boundedStdout(raw: string, summary: () => string): string {
  return raw.length <= EVIDENCE_STDOUT_LIMIT ? raw : clamp(summary(), EVIDENCE_STDOUT_LIMIT);
}

/** The evidence for one command. */
export function toEvidence(command: string, outcome: ExecOutcome): CheckEvidence {
  return {
    command: clamp(command, EVIDENCE_COMMAND_LIMIT),
    exitCode: outcome.exitCode,
    stdout: clamp(outcome.stdout, EVIDENCE_STDOUT_LIMIT),
    stderr: clamp(outcome.stderr, EVIDENCE_STDERR_LIMIT),
    durationMs: Math.max(0, Math.round(outcome.durationMs)),
  };
}

/**
 * The evidence for a check that read several commands and measured one summary.
 *
 * `exitCode` is 0 when every command ran to completion (a command that answers with a non-zero
 * exit still completed) and null when one never started or was killed, which is the same meaning
 * it carries for a single command.
 */
export function toSummaryEvidence(
  command: string,
  outcomes: readonly ExecOutcome[],
  summary: string,
): CheckEvidence {
  const durations = outcomes.map((outcome) => Math.max(0, Math.round(outcome.durationMs)));

  const stderrLines: string[] = [];

  for (const outcome of outcomes) {
    const text = outcome.stderr.trim();

    if (text !== "") stderrLines.push(text);
  }

  const stderr = stderrLines.join("\n");

  const everyCommandRan = outcomes.every((outcome) => outcome.exitCode !== null);

  return {
    command: clamp(command, EVIDENCE_COMMAND_LIMIT),
    exitCode: everyCommandRan ? 0 : null,
    stdout: clamp(summary, EVIDENCE_STDOUT_LIMIT),
    stderr: clamp(stderr, EVIDENCE_STDERR_LIMIT),
    durationMs: durations.length === 0 ? 0 : Math.max(...durations),
  };
}

/**
 * The evidence for a check that did not run its command at all, with the reason in `stderr`.
 *
 * The exit code is null because no command ran; a check that reports this is `unknown` by
 * construction, and saying so in the evidence keeps the dashboard honest about why.
 */
export function toUnmeasuredEvidence(
  command: string,
  stdout: string,
  stderr: string,
): CheckEvidence {
  return {
    command: clamp(command, EVIDENCE_COMMAND_LIMIT),
    exitCode: null,
    stdout: clamp(stdout, EVIDENCE_STDOUT_LIMIT),
    stderr: clamp(stderr, EVIDENCE_STDERR_LIMIT),
    durationMs: 0,
  };
}

/** One check's result, with the reason the API accepts. */
export function checkResult(
  checkType: DeviceCheckType,
  status: CheckStatus,
  reason: CheckReason,
  evidence: CheckEvidence,
  observedAt: string,
): CheckResult {
  return { checkType, status, reason, evidence, observedAt };
}

/**
 * The permission errors that reach a check as a plain non-zero exit.
 *
 * The runner classifies `EACCES`, `not authorized` and `operation not permitted` itself. The
 * tools add their own wording: PowerShell writes `Access is denied.`, `reg query` writes
 * `ERROR: Access is denied.`, and ufw writes `You need to be root`. Those exits are `failed`, so
 * the check reads them here rather than reporting the disk, the firewall or the policy as
 * unreadable for no stated reason.
 */
const PERMISSION_ERRORS =
  /access is denied|requires elevation|you need to be root|operation not permitted|permission denied|not authori[sz]ed/i;

/**
 * The reason a command that never answered gives, or null when it produced output to read.
 *
 * A non-zero exit is not a failure here: several tools answer with one (`systemctl is-active`
 * exits 3 for `inactive`, `firewall-cmd --state` exits 252 for `not running`, `reg query` exits 1
 * for a value that is not set). Those are measurements, and each check reads them itself. What is
 * decided here is only the run that produced no answer at all.
 */
export function unansweredReason(outcome: ExecOutcome): CheckReason | null {
  if (outcome.error === "timed_out") return "timed_out";

  if (outcome.error === "permission_denied") return "permission_denied";

  if (outcome.error === "not_found") return "command_failed";

  if (PERMISSION_ERRORS.test(outcome.stderr)) return "permission_denied";

  // A process that never started has no exit code and nothing to read.
  if (outcome.exitCode === null) return "command_failed";

  return null;
}

/**
 * Command output held to a schema, or null when it is not JSON of that shape.
 *
 * Parsing is a total function on purpose: a command that prints a warning, a localized message or
 * a page of HTML turns into null, which a check reports as `unknown`.
 */
export function parseJson<S extends Schema.Top & { readonly DecodingServices: never }>(
  schema: S,
  text: string,
): S["Type"] | null {
  return Option.getOrNull(Schema.decodeUnknownOption(Schema.fromJsonString(schema))(text));
}
