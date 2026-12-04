import type { CheckReason, CheckResult } from "../../shared/types.ts";
import { checkResult, unansweredReason, toEvidence } from "../evidence.ts";
import { windowsSystemRoot, type ExecOutcome } from "../exec.ts";
import type { CheckContext, CheckDefinition } from "../types.ts";

/** The command this check runs, as the evidence records it. */
export const PASSWORD_POLICY_COMMAND = "net accounts";

/** The account tool under the installed system root. */
export function netPath(): string {
  return `${windowsSystemRoot()}\\System32\\net.exe`;
}

const NET_ARGS: readonly string[] = ["accounts"];

/** `net accounts` reads the local account database; a run this long is stuck, not slow. */
export const PASSWORD_POLICY_TIMEOUT_MS = 10_000;

/** The shortest minimum password length the check accepts, in characters. */
export const MINIMUM_PASSWORD_LENGTH = 8;

/**
 * The one line the check reads.
 *
 * Anchored to the start of the line so "Minimum password age (days)" cannot match. `net accounts`
 * is localized, so when this English label is absent the check reads the line by its position.
 */
const MINIMUM_LENGTH_LINE = /^Minimum password length:\s+(\d+)\s*$/im;

/**
 * Every language prints the same table in the same order, and the minimum password length is its
 * fourth line: logoff, minimum age, maximum age, minimum length.
 */
const MINIMUM_LENGTH_POSITION = 3;

/** The number after the label's colon, at the end of a localized line. */
const LOCALIZED_VALUE = /:\s*(\d+)\s*$/;

/** The minimum length as printed, from the English label or else from its line position. */
function minimumLengthOf(stdout: string): string | undefined {
  const english = MINIMUM_LENGTH_LINE.exec(stdout)?.[1];

  if (english !== undefined) return english;

  const lines = stdout.split(/\r?\n/).filter((line) => line.trim() !== "");

  return LOCALIZED_VALUE.exec(lines[MINIMUM_LENGTH_POSITION] ?? "")?.[1];
}

/**
 * Turns one command outcome into the tri-state result.
 *
 * A readable value under eight characters is a measured `fail`. A command that could not run, an
 * empty output or output we cannot place is `unknown`, never a weak password policy.
 */
export function parsePasswordPolicy(outcome: ExecOutcome, observedAt: string): CheckResult {
  const evidence = toEvidence(PASSWORD_POLICY_COMMAND, outcome);
  const unanswered = unansweredReason(outcome);

  if (unanswered !== null) {
    return checkResult("password_policy", "unknown", unanswered, evidence, observedAt);
  }

  if (outcome.stdout.trim() === "") {
    return checkResult("password_policy", "unknown", "empty_output", evidence, observedAt);
  }

  const printed = minimumLengthOf(outcome.stdout);

  if (printed === undefined) {
    return checkResult("password_policy", "unknown", "unrecognized_output", evidence, observedAt);
  }

  const minimumLength = Number.parseInt(printed, 10);

  const longEnough =
    Number.isSafeInteger(minimumLength) && minimumLength >= MINIMUM_PASSWORD_LENGTH;

  return checkResult(
    "password_policy",
    longEnough ? "pass" : "fail",
    longEnough ? "enabled" : "disabled",
    evidence,
    observedAt,
  );
}

const COULD_NOT_READ =
  "We could not read the password policy. Restart the agent or contact your admin.";

const SENTENCES: Record<CheckReason, string> = {
  enabled: "The minimum password length is 8 characters or more.",
  disabled: "The minimum password length is under 8 characters.",
  command_failed: COULD_NOT_READ,
  permission_denied: COULD_NOT_READ,
  unrecognized_output: COULD_NOT_READ,
  empty_output: COULD_NOT_READ,
  timed_out: "Reading the password policy took too long.",
};

/** The local account password policy on Windows. */
export const windowsPasswordPolicy: CheckDefinition = {
  type: "password_policy",
  platforms: ["windows"],
  label: "Password policy",
  command: PASSWORD_POLICY_COMMAND,
  timeoutMs: PASSWORD_POLICY_TIMEOUT_MS,

  async run(context: CheckContext): Promise<CheckResult> {
    const observedAt = context.now().toISOString();

    const outcome = await context.exec(netPath(), NET_ARGS, {
      timeoutMs: PASSWORD_POLICY_TIMEOUT_MS,
      signal: context.signal,
    });

    return parsePasswordPolicy(outcome, observedAt);
  },

  describe(checkResultValue: CheckResult): string {
    if (checkResultValue.reason !== undefined) {
      return SENTENCES[checkResultValue.reason];
    }

    if (checkResultValue.status === "pass") return SENTENCES.enabled;

    if (checkResultValue.status === "fail") return SENTENCES.disabled;

    return COULD_NOT_READ;
  },

  value(checkResultValue: CheckResult): string {
    if (checkResultValue.status === "pass") return "8+";

    if (checkResultValue.status === "fail") return "Under 8";

    return "Unknown";
  },

  fix: {
    label: "Open sign-in options",
    sentence: "Ask your admin to raise the minimum password length in the account policy.",
    settingsUrls: ["ms-settings:signinoptions"],
  },
};
