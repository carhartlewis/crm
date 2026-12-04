import { Schema } from "effect";
import type { CheckReason, CheckResult } from "../../shared/types.ts";
import { checkResult, unansweredReason, parseJson, toEvidence } from "../evidence.ts";
import type { ExecOutcome } from "../exec.ts";
import type { CheckContext, CheckDefinition } from "../types.ts";
import { powershellArgs, powershellPath } from "./powershell.ts";

/** The command this check runs, as the evidence records it. */
export const ANTIVIRUS_COMMAND = "powershell Get-MpComputerStatus";

const ANTIVIRUS_SCRIPT =
  "Get-MpComputerStatus | Select-Object RealTimeProtectionEnabled,AntivirusSignatureAge | ConvertTo-Json";

/** Defender answers from the local service; a run this long is stuck, not slow. */
export const ANTIVIRUS_TIMEOUT_MS = 10_000;

/** A definition older than this is a definition that no longer recognizes current malware. */
export const MAX_SIGNATURE_AGE_DAYS = 7;

/**
 * What `Get-MpComputerStatus` answers.
 *
 * `Select-Object` keeps both keys even when Defender has no value for one, so the age is nullable.
 * Extra keys are ignored: the cmdlet returns a large object and only these two are read.
 */
const AntivirusStatusSchema = Schema.Struct({
  RealTimeProtectionEnabled: Schema.Boolean,
  AntivirusSignatureAge: Schema.optional(
    Schema.NullOr(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  ),
});

/**
 * Turns one command outcome into the tri-state result.
 *
 * Real-time protection off is a measured `fail` on its own. Stale definitions are a `fail` only
 * when both the flag and the age were read; a missing age is `unknown`, because a Defender that
 * cannot report its definitions must not become either a pass or a fail.
 */
export function parseAntivirusStatus(outcome: ExecOutcome, observedAt: string): CheckResult {
  const evidence = toEvidence(ANTIVIRUS_COMMAND, outcome);
  const unanswered = unansweredReason(outcome);

  if (unanswered !== null) {
    return checkResult("antivirus", "unknown", unanswered, evidence, observedAt);
  }

  if (outcome.stdout.trim() === "") {
    return checkResult("antivirus", "unknown", "empty_output", evidence, observedAt);
  }

  const status = parseJson(AntivirusStatusSchema, outcome.stdout);

  if (status === null) {
    return checkResult("antivirus", "unknown", "unrecognized_output", evidence, observedAt);
  }

  if (!status.RealTimeProtectionEnabled) {
    return checkResult("antivirus", "fail", "disabled", evidence, observedAt);
  }

  const age = status.AntivirusSignatureAge;

  if (age === null || age === undefined) {
    return checkResult("antivirus", "unknown", "empty_output", evidence, observedAt);
  }

  if (age > MAX_SIGNATURE_AGE_DAYS) {
    return checkResult("antivirus", "fail", "disabled", evidence, observedAt);
  }

  return checkResult("antivirus", "pass", "enabled", evidence, observedAt);
}

const COULD_NOT_READ =
  "We could not read antivirus status. Restart the agent or contact your admin.";

const SENTENCES: Record<CheckReason, string> = {
  enabled: "Real-time protection is on and the antivirus definitions are current.",
  disabled: "Real-time protection is off, or the antivirus definitions are more than a week old.",
  command_failed: COULD_NOT_READ,
  permission_denied: COULD_NOT_READ,
  unrecognized_output: COULD_NOT_READ,
  empty_output: COULD_NOT_READ,
  timed_out: "Reading antivirus status took too long.",
};

/** Windows Security antivirus protection. */
export const windowsAntivirus: CheckDefinition = {
  type: "antivirus",
  platforms: ["windows"],
  label: "Antivirus protection",
  command: ANTIVIRUS_COMMAND,
  timeoutMs: ANTIVIRUS_TIMEOUT_MS,

  async run(context: CheckContext): Promise<CheckResult> {
    const observedAt = context.now().toISOString();

    const outcome = await context.exec(powershellPath(), powershellArgs(ANTIVIRUS_SCRIPT), {
      timeoutMs: ANTIVIRUS_TIMEOUT_MS,
      signal: context.signal,
    });

    return parseAntivirusStatus(outcome, observedAt);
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
    label: "Open Windows Security",
    sentence: "Turn on real-time protection and let Windows Security update its definitions.",
    settingsUrls: ["ms-settings:windowsdefender"],
  },
};
