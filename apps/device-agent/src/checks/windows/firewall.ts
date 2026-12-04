import { Schema } from "effect";
import type { CheckReason, CheckResult } from "../../shared/types.ts";
import { checkResult, unansweredReason, parseJson, toEvidence } from "../evidence.ts";
import type { ExecOutcome } from "../exec.ts";
import type { CheckContext, CheckDefinition } from "../types.ts";
import { powershellArgs, powershellPath } from "./powershell.ts";

/** The command this check runs, as the evidence records it. */
export const FIREWALL_COMMAND = "powershell Get-NetFirewallProfile -PolicyStore ActiveStore";

/**
 * Every profile, with `Enabled` cast to a boolean.
 *
 * `Enabled` is a `GpoBoolean`, an enum that `ConvertTo-Json` can serialize as 0/1; the cast makes
 * the evidence carry the `true`/`false` the check-in rule reads.
 */
const FIREWALL_SCRIPT =
  "Get-NetFirewallProfile -PolicyStore ActiveStore | Select-Object Name,@{Name='Enabled';Expression={[bool]$_.Enabled}} | ConvertTo-Json";

/** The firewall service answers locally; a run this long is stuck, not slow. */
export const FIREWALL_TIMEOUT_MS = 10_000;

/**
 * One profile as `ConvertTo-Json` prints it.
 *
 * PowerShell answers with a single object when one profile exists and an array when several do,
 * so both shapes are read. Only `Enabled` decides the result; `Name` is kept so the evidence names
 * the profile that is off.
 */
const FirewallProfileSchema = Schema.Struct({
  Name: Schema.String,
  Enabled: Schema.Boolean,
});

const FirewallProfilesSchema = Schema.Union([
  FirewallProfileSchema,
  Schema.Array(FirewallProfileSchema),
]);

function toProfiles(value: typeof FirewallProfilesSchema.Type) {
  return Array.isArray(value) ? value : [value];
}

/**
 * Turns one command outcome into the tri-state result.
 *
 * Every profile on is a `pass`; any profile off is a measured `fail`. An empty list, a shape we do
 * not read or a run that never answered is `unknown`: a firewall with no readable profile says
 * nothing about the machine.
 */
export function parseFirewallProfiles(outcome: ExecOutcome, observedAt: string): CheckResult {
  const evidence = toEvidence(FIREWALL_COMMAND, outcome);
  const unanswered = unansweredReason(outcome);

  if (unanswered !== null) {
    return checkResult("firewall", "unknown", unanswered, evidence, observedAt);
  }

  if (outcome.stdout.trim() === "") {
    return checkResult("firewall", "unknown", "empty_output", evidence, observedAt);
  }

  const parsed = parseJson(FirewallProfilesSchema, outcome.stdout);

  if (parsed === null) {
    return checkResult("firewall", "unknown", "unrecognized_output", evidence, observedAt);
  }

  const profiles = toProfiles(parsed);

  if (profiles.length === 0) {
    return checkResult("firewall", "unknown", "empty_output", evidence, observedAt);
  }

  const everyProfileOn = profiles.every((profile) => profile.Enabled);

  return checkResult(
    "firewall",
    everyProfileOn ? "pass" : "fail",
    everyProfileOn ? "enabled" : "disabled",
    evidence,
    observedAt,
  );
}

const COULD_NOT_READ =
  "We could not read firewall status. Restart the agent or contact your admin.";

const SENTENCES: Record<CheckReason, string> = {
  enabled: "Every firewall profile is on.",
  disabled: "A firewall profile is off.",
  command_failed: COULD_NOT_READ,
  permission_denied: COULD_NOT_READ,
  unrecognized_output: COULD_NOT_READ,
  empty_output: COULD_NOT_READ,
  timed_out: "Reading firewall status took too long.",
};

/** Windows Defender Firewall, all profiles. */
export const windowsFirewall: CheckDefinition = {
  type: "firewall",
  platforms: ["windows"],
  label: "Firewall",
  command: FIREWALL_COMMAND,
  timeoutMs: FIREWALL_TIMEOUT_MS,

  async run(context: CheckContext): Promise<CheckResult> {
    const observedAt = context.now().toISOString();

    const outcome = await context.exec(powershellPath(), powershellArgs(FIREWALL_SCRIPT), {
      timeoutMs: FIREWALL_TIMEOUT_MS,
      signal: context.signal,
    });

    return parseFirewallProfiles(outcome, observedAt);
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
    sentence: "Turn on every firewall profile so this PC is not open to the network.",
    settingsUrls: ["ms-settings:windowsdefender"],
  },
};
