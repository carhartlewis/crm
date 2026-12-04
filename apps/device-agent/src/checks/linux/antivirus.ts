import type { CheckReason, CheckResult } from "../../shared/types.ts";
import { checkResult, unansweredReason, toEvidence } from "../evidence.ts";
import type { ExecOutcome } from "../exec.ts";
import type { CheckContext, CheckDefinition } from "../types.ts";

/** The command this check runs, as the evidence records it. */
export const ANTIVIRUS_COMMAND = "systemctl is-active clamav-daemon";

export const SYSTEMCTL_PATH = "/usr/bin/systemctl";

export const CLAMAV_UNIT = "clamav-daemon";

const SYSTEMCTL_ARGS: readonly string[] = ["is-active", CLAMAV_UNIT];

/** `systemctl` answers from the running manager; a run this long is stuck, not slow. */
export const ANTIVIRUS_TIMEOUT_MS = 10_000;

/** The states that mean the daemon is up, and the ones that mean it is not. */
const ACTIVE = "active";

const STOPPED: ReadonlySet<string> = new Set(["inactive", "failed"]);

/**
 * Turns one command outcome into the tri-state result.
 *
 * `systemctl is-active` exits 0 for `active` and 3 for `inactive` or `failed`; both are answers,
 * so the exit code is not read as a failure. Any other state (`activating`, `reloading`,
 * `unknown`) or no output at all is `unknown`, because a service that is coming up has not yet
 * protected the disk.
 */
export function parseClamavStatus(outcome: ExecOutcome, observedAt: string): CheckResult {
  const evidence = toEvidence(ANTIVIRUS_COMMAND, outcome);
  const unanswered = unansweredReason(outcome);

  if (unanswered !== null) {
    return checkResult("antivirus", "unknown", unanswered, evidence, observedAt);
  }

  const state = outcome.stdout.trim();

  if (state === "") {
    return checkResult("antivirus", "unknown", "empty_output", evidence, observedAt);
  }

  if (state === ACTIVE) {
    return checkResult("antivirus", "pass", "enabled", evidence, observedAt);
  }

  if (STOPPED.has(state)) {
    return checkResult("antivirus", "fail", "disabled", evidence, observedAt);
  }

  return checkResult("antivirus", "unknown", "unrecognized_output", evidence, observedAt);
}

const COULD_NOT_READ =
  "We could not read the ClamAV service state. Restart the agent or contact your admin.";

const SENTENCES: Record<CheckReason, string> = {
  enabled: "ClamAV is running.",
  disabled: "ClamAV is not running. Start the clamav-daemon service.",
  command_failed: COULD_NOT_READ,
  permission_denied: COULD_NOT_READ,
  unrecognized_output: COULD_NOT_READ,
  empty_output: COULD_NOT_READ,
  timed_out: "Reading the ClamAV service state took too long.",
};

/** The ClamAV daemon, the antivirus this agent knows on Linux. */
export const linuxAntivirus: CheckDefinition = {
  type: "antivirus",
  platforms: ["linux"],
  label: "Antivirus (ClamAV)",
  command: ANTIVIRUS_COMMAND,
  timeoutMs: ANTIVIRUS_TIMEOUT_MS,

  async run(context: CheckContext): Promise<CheckResult> {
    const observedAt = context.now().toISOString();

    const outcome = await context.exec(SYSTEMCTL_PATH, SYSTEMCTL_ARGS, {
      timeoutMs: ANTIVIRUS_TIMEOUT_MS,
      signal: context.signal,
    });

    return parseClamavStatus(outcome, observedAt);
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
    if (checkResultValue.status === "pass") return "Running";

    if (checkResultValue.status === "fail") return "Stopped";

    return "Unknown";
  },
};
