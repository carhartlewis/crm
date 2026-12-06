import type { DeviceCheckClaim } from "@comp/core/api";
import {
  type DeviceAgentReason,
  type DeviceCheckKind,
  type DeviceCheckReason,
  type DeviceCheckStatus,
} from "@comp/core/compliance";
import { Option, Schema } from "effect";

/** What the check-in rules share (spec 9.6): verdict shapes, limits and the measured-claim check. */

/** The reasons an agent may send with an `unknown` claim: read failures only. */
const AGENT_FAILURE_REASONS = [
  "command_failed",
  "permission_denied",
  "unrecognized_output",
  "empty_output",
  "timed_out",
] as const satisfies readonly DeviceAgentReason[];

/** What one claim's reported output supports. */
export interface ClaimVerdict {
  readonly status: DeviceCheckStatus;
  readonly reason: DeviceCheckReason | null;
}

/** One stored check of a check-in: its result, and the evidence it rests on (never synced). */
export interface StoredCheck {
  readonly kind: DeviceCheckKind;
  readonly status: DeviceCheckStatus;
  readonly reason: DeviceCheckReason | null;
  readonly observedAt: Date;
  readonly command: string | null;
  readonly output: string | null;
}

export const OUTPUT_MAX = 2000;

export const COMMAND_MAX = 100;

/** How far back an agent's observation time may lie before the server uses its own. */
export const OBSERVED_PAST_MS = 24 * 60 * 60 * 1000;

/** How far ahead an agent's clock may run before the server uses its own. */
export const OBSERVED_FUTURE_MS = 5 * 60 * 1000;

export const UNVERIFIABLE: ClaimVerdict = { status: "unknown", reason: "unverifiable" };

/** A seconds setting a reader may find missing or null. */
export const Seconds = Schema.optional(Schema.NullOr(Schema.Number));

/** What one evidence reader found: a measured state, or a refusal to decide. */
export type Measurement = "pass" | "fail" | null;

/** The agent's failure reason, or `unrecognized_output` for anything else. */
export function agentFailureReason(reason: DeviceAgentReason | undefined): DeviceCheckReason {
  return AGENT_FAILURE_REASONS.find((failure) => failure === reason) ?? "unrecognized_output";
}

/**
 * JSON evidence decoded with a schema, or null when it is not the documented shape: a value of
 * the wrong type makes the claim unverifiable rather than a guess.
 */
export function decodeJson<S extends Schema.Top & { readonly DecodingServices: never }>(
  stdout: string,
  schema: S,
): S["Type"] | null {
  return Option.getOrNull(Schema.decodeUnknownOption(Schema.fromJsonString(schema))(stdout));
}

/**
 * Confirms a pass or fail claim against one reader of the recorded output. A pass needs the
 * tool's success exit code, 0 unless the rule says otherwise; a fail may use any code the tool
 * documents for a measured "no" (`systemctl is-active` answers 3). A claim the agent already
 * calls unknown keeps its own failure reason.
 */
export function verifyMeasured(
  claim: DeviceCheckClaim,
  rule: {
    readonly read: (stdout: string, command: string) => Measurement;
    readonly passExitCodes?: readonly (number | null)[];
    readonly failExitCodes?: readonly (number | null)[];
  },
): ClaimVerdict {
  if (claim.status === "unknown") {
    return { status: "unknown", reason: agentFailureReason(claim.reason) };
  }

  const measured = rule.read(claim.evidence.stdout, claim.evidence.command);
  const passCodes = rule.passExitCodes ?? [0];
  const failCodes = rule.failExitCodes ?? [0];

  if (claim.status === "pass") {
    return measured === "pass" && passCodes.includes(claim.evidence.exit_code)
      ? { status: "pass", reason: "enabled" }
      : UNVERIFIABLE;
  }

  return measured === "fail" && failCodes.includes(claim.evidence.exit_code)
    ? { status: "fail", reason: "disabled" }
    : UNVERIFIABLE;
}
