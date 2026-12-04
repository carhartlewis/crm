import { MAC_FIREWALL_SETTINGS_URLS } from "../../shared/constants.ts";
import type { CheckReason, CheckResult, CheckStatus } from "../../shared/types.ts";
import { toEvidence } from "../evidence.ts";
import type { ExecOutcome } from "../exec.ts";
import type { CheckContext, CheckDefinition } from "../types.ts";

/** The command this check runs, as the evidence records it. */
export const MAC_FIREWALL_COMMAND = "socketfilterfw --getglobalstate";

export const SOCKETFILTERFW_PATH = "/usr/libexec/ApplicationFirewall/socketfilterfw";

const MAC_FIREWALL_ARGS: readonly string[] = ["--getglobalstate"];

/** `socketfilterfw` reads a local setting; a run this long is stuck, not slow. */
export const MAC_FIREWALL_TIMEOUT_MS = 10_000;

/**
 * `Firewall is enabled. (State = 1)`, or `(State = 2)` when it also blocks every incoming
 * connection, and `Firewall is disabled. (State = 0)`. The API reads the same line, so a claim
 * and its rule cannot drift.
 */
const STATE = /^Firewall is (enabled|disabled)\.\s*\(State\s*=\s*(\d)\)\s*$/im;

function result(
  status: CheckStatus,
  reason: CheckReason,
  outcome: ExecOutcome,
  observedAt: string,
): CheckResult {
  return {
    checkType: "firewall",
    status,
    reason,
    evidence: toEvidence(MAC_FIREWALL_COMMAND, outcome),
    observedAt,
  };
}

/** One command outcome to the tri-state result. A fail needs a measured `State = 0`. */
export function parseMacFirewall(outcome: ExecOutcome, observedAt: string): CheckResult {
  if (outcome.error === "timed_out") return result("unknown", "timed_out", outcome, observedAt);

  if (outcome.error === "permission_denied") {
    return result("unknown", "permission_denied", outcome, observedAt);
  }

  if (outcome.error !== undefined) {
    return result("unknown", "command_failed", outcome, observedAt);
  }

  const output = outcome.stdout.trim();

  if (output === "") return result("unknown", "empty_output", outcome, observedAt);

  const match = STATE.exec(output);
  const word = match?.[1]?.toLowerCase();
  const state = match?.[2];

  if (word === "enabled" && (state === "1" || state === "2")) {
    return result("pass", "enabled", outcome, observedAt);
  }

  if (word === "disabled" && state === "0") return result("fail", "disabled", outcome, observedAt);

  return result("unknown", "unrecognized_output", outcome, observedAt);
}

const COULD_NOT_READ = "We could not read the firewall setting. Restart the agent.";

const SENTENCES: Readonly<Record<CheckReason, string>> = {
  enabled: "The firewall is on.",
  disabled: "The firewall is off. Turn it on in System Settings.",
  command_failed: COULD_NOT_READ,
  permission_denied: COULD_NOT_READ,
  unrecognized_output: COULD_NOT_READ,
  empty_output: COULD_NOT_READ,
  timed_out: "Reading the firewall setting took too long.",
};

/** The application firewall on macOS. */
export const macFirewall: CheckDefinition = {
  type: "firewall",
  platforms: ["macos"],
  label: "Firewall",
  command: MAC_FIREWALL_COMMAND,
  timeoutMs: MAC_FIREWALL_TIMEOUT_MS,

  async run(context: CheckContext): Promise<CheckResult> {
    const observedAt = context.now().toISOString();

    const outcome = await context.exec(SOCKETFILTERFW_PATH, MAC_FIREWALL_ARGS, {
      timeoutMs: MAC_FIREWALL_TIMEOUT_MS,
      signal: context.signal,
    });

    return parseMacFirewall(outcome, observedAt);
  },

  describe(checkResult: CheckResult): string {
    if (checkResult.reason !== undefined) return SENTENCES[checkResult.reason];

    return checkResult.status === "pass" ? SENTENCES.enabled : COULD_NOT_READ;
  },

  value(checkResult: CheckResult): string {
    if (checkResult.status === "pass") return "On";

    if (checkResult.status === "fail") return "Off";

    return "Unknown";
  },

  fix: {
    label: "Open Firewall settings",
    sentence: "Turn on the firewall so other machines cannot reach services on this Mac.",
    settingsUrls: MAC_FIREWALL_SETTINGS_URLS,
  },
};
