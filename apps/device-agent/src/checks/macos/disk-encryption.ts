import {
  EVIDENCE_COMMAND_LIMIT,
  EVIDENCE_STDERR_LIMIT,
  EVIDENCE_STDOUT_LIMIT,
  FILEVAULT_SETTINGS_URLS,
} from "../../shared/constants.ts";
import type { CheckEvidence, CheckReason, CheckResult, CheckStatus } from "../../shared/types.ts";
import type { ExecOutcome } from "../exec.ts";
import type { CheckContext, CheckDefinition } from "../types.ts";

/** The command this check runs, as the evidence records it. */
export const FILEVAULT_COMMAND = "fdesetup status";

export const FDESETUP_PATH = "/usr/bin/fdesetup";

const FILEVAULT_ARGS: readonly string[] = ["status"];

/** `fdesetup` answers from the local disk; a run this long is stuck, not slow. */
export const FILEVAULT_TIMEOUT_MS = 10_000;

/**
 * `FileVault is On.` / `FileVault is Off.`, case-insensitive, period optional.
 *
 * On is line-anchored: macOS adds lines such as `Encryption in progress: …` after it. Off must
 * be the whole output: `Off` followed by `Deferred enablement appears to be active …` means it
 * turns on at the next login, which is not a measured fail. Anything else, including output that
 * names both states, is `unrecognized_output` and therefore unknown.
 */
const FILEVAULT_ON = /^filevault is on\.?$/im;

const FILEVAULT_OFF = /^filevault is off\.?$/i;

/** Any mention, used to refuse output that says both. */
const FILEVAULT_ON_ANYWHERE = /filevault is on/i;

const FILEVAULT_OFF_ANYWHERE = /filevault is off/i;

function clamp(value: string, limit: number): string {
  return value.length > limit ? value.slice(0, limit) : value;
}

/** The evidence for one run, truncated to what the API accepts. */
export function toEvidence(outcome: ExecOutcome): CheckEvidence {
  return {
    command: clamp(FILEVAULT_COMMAND, EVIDENCE_COMMAND_LIMIT),
    exitCode: outcome.exitCode,
    stdout: clamp(outcome.stdout, EVIDENCE_STDOUT_LIMIT),
    stderr: clamp(outcome.stderr, EVIDENCE_STDERR_LIMIT),
    durationMs: Math.max(0, Math.round(outcome.durationMs)),
  };
}

function result(
  status: CheckStatus,
  reason: CheckReason,
  outcome: ExecOutcome,
  observedAt: string,
): CheckResult {
  return {
    checkType: "disk_encryption",
    status,
    reason,
    evidence: toEvidence(outcome),
    observedAt,
  };
}

/**
 * Turns one command outcome into the tri-state result.
 *
 * A `fail` needs a measured "FileVault is Off." Anything short of that is `unknown`: a command
 * that could not run, timed out, printed nothing or printed something we do not recognise says
 * nothing about the disk.
 */
export function parseFileVaultStatus(outcome: ExecOutcome, observedAt: string): CheckResult {
  if (outcome.error === "timed_out") {
    return result("unknown", "timed_out", outcome, observedAt);
  }

  if (outcome.error === "permission_denied") {
    return result("unknown", "permission_denied", outcome, observedAt);
  }

  if (outcome.error !== undefined) {
    return result("unknown", "command_failed", outcome, observedAt);
  }

  const output = outcome.stdout.trim();

  if (output === "") {
    return result("unknown", "empty_output", outcome, observedAt);
  }

  // On may be followed by progress lines; Off must stand alone (see above).
  if (FILEVAULT_ON.test(output) && !FILEVAULT_OFF_ANYWHERE.test(output)) {
    return result("pass", "enabled", outcome, observedAt);
  }

  if (FILEVAULT_OFF.test(output) && !FILEVAULT_ON_ANYWHERE.test(output)) {
    return result("fail", "disabled", outcome, observedAt);
  }

  return result("unknown", "unrecognized_output", outcome, observedAt);
}

const COULD_NOT_READ =
  "We could not read FileVault status. Restart the agent or contact your admin.";

const SENTENCES: Record<CheckReason, string> = {
  enabled: "FileVault is on.",
  disabled: "FileVault is off. Turn it on in System Settings.",
  command_failed: COULD_NOT_READ,
  permission_denied: COULD_NOT_READ,
  unrecognized_output: COULD_NOT_READ,
  empty_output: COULD_NOT_READ,
  timed_out: "Reading FileVault status took too long.",
};

/** FileVault disk encryption on macOS. */
export const macDiskEncryption: CheckDefinition = {
  type: "disk_encryption",
  platforms: ["macos"],
  label: "Disk encryption (FileVault)",
  command: FILEVAULT_COMMAND,
  timeoutMs: FILEVAULT_TIMEOUT_MS,

  async run(context: CheckContext): Promise<CheckResult> {
    const observedAt = context.now().toISOString();

    const outcome = await context.exec(FDESETUP_PATH, FILEVAULT_ARGS, {
      timeoutMs: FILEVAULT_TIMEOUT_MS,
      signal: context.signal,
    });

    return parseFileVaultStatus(outcome, observedAt);
  },

  describe(checkResult: CheckResult): string {
    if (checkResult.reason !== undefined) return SENTENCES[checkResult.reason];

    if (checkResult.status === "pass") return SENTENCES.enabled;

    if (checkResult.status === "fail") return SENTENCES.disabled;

    return COULD_NOT_READ;
  },

  // The window's right-hand column. An unknown result says so rather than showing "Off", which
  // would claim a measurement the check never made.
  value(checkResult: CheckResult): string {
    if (checkResult.status === "pass") return "On";

    if (checkResult.status === "fail") return "Off";

    return "Unknown";
  },

  fix: {
    label: "Open FileVault settings",
    sentence: "Turn on FileVault so the data on this Mac stays safe if it is lost or stolen.",
    settingsUrls: FILEVAULT_SETTINGS_URLS,
  },
};
