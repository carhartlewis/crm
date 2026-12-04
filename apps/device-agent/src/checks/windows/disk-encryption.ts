import type { CheckReason, CheckResult } from "../../shared/types.ts";
import { checkResult, unansweredReason, toEvidence } from "../evidence.ts";
import type { ExecOutcome } from "../exec.ts";
import type { CheckContext, CheckDefinition } from "../types.ts";
import { powershellArgs, powershellPath } from "./powershell.ts";

/** The command this check runs, as the evidence records it. */
export const BITLOCKER_COMMAND = "powershell Get-BitLockerVolume -MountPoint $env:SystemDrive";

const BITLOCKER_SCRIPT =
  "Get-BitLockerVolume -MountPoint $env:SystemDrive | Select-Object -ExpandProperty ProtectionStatus";

/** BitLocker answers from the local disk; a run this long is stuck, not slow. */
export const BITLOCKER_TIMEOUT_MS = 10_000;

/**
 * BitLocker's `ProtectionStatus`, as PowerShell prints it.
 *
 * The value is an enum, so PowerShell 5.1 formats it by name (`On`, `Off`, `Unknown`) while the
 * check-in rule names the numeric values (1, 0). Both are read; anything else, including a
 * suspended volume, is a state this check does not measure.
 */
const PROTECTION_ON = /^(?:1|on)$/i;

const PROTECTION_OFF = /^(?:0|off)$/i;

/**
 * Turns one command outcome into the tri-state result.
 *
 * A `fail` needs a measured `Off`. A command that could not run, printed nothing or printed a
 * state we do not read says nothing about the disk, so it is `unknown`.
 */
export function parseBitLockerStatus(outcome: ExecOutcome, observedAt: string): CheckResult {
  const evidence = toEvidence(BITLOCKER_COMMAND, outcome);
  const unanswered = unansweredReason(outcome);

  if (unanswered !== null) {
    return checkResult("disk_encryption", "unknown", unanswered, evidence, observedAt);
  }

  const output = outcome.stdout.trim();

  if (output === "") {
    return checkResult("disk_encryption", "unknown", "empty_output", evidence, observedAt);
  }

  if (PROTECTION_ON.test(output)) {
    return checkResult("disk_encryption", "pass", "enabled", evidence, observedAt);
  }

  if (PROTECTION_OFF.test(output)) {
    return checkResult("disk_encryption", "fail", "disabled", evidence, observedAt);
  }

  return checkResult("disk_encryption", "unknown", "unrecognized_output", evidence, observedAt);
}

const COULD_NOT_READ =
  "We could not read BitLocker status. Restart the agent or contact your admin.";

const SENTENCES: Record<CheckReason, string> = {
  enabled: "BitLocker is on.",
  disabled: "BitLocker is off. Turn it on in Windows Settings.",
  command_failed: COULD_NOT_READ,
  permission_denied: COULD_NOT_READ,
  unrecognized_output: COULD_NOT_READ,
  empty_output: COULD_NOT_READ,
  timed_out: "Reading BitLocker status took too long.",
};

/** BitLocker disk encryption on Windows. */
export const windowsDiskEncryption: CheckDefinition = {
  type: "disk_encryption",
  platforms: ["windows"],
  label: "Disk encryption (BitLocker)",
  command: BITLOCKER_COMMAND,
  timeoutMs: BITLOCKER_TIMEOUT_MS,

  async run(context: CheckContext): Promise<CheckResult> {
    const observedAt = context.now().toISOString();

    const outcome = await context.exec(powershellPath(), powershellArgs(BITLOCKER_SCRIPT), {
      timeoutMs: BITLOCKER_TIMEOUT_MS,
      signal: context.signal,
    });

    return parseBitLockerStatus(outcome, observedAt);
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
    if (checkResultValue.status === "pass") return "On";

    if (checkResultValue.status === "fail") return "Off";

    return "Unknown";
  },

  fix: {
    label: "Open device encryption settings",
    sentence: "Turn on BitLocker so the data on this PC stays safe if it is lost or stolen.",
    settingsUrls: ["ms-settings:deviceencryption"],
  },
};
