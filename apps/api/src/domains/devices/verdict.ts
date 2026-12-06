import type { DeviceCheckClaim } from "@comp/core/api";
import {
  DEVICE_CHECK_KINDS,
  type DeviceCheckKind,
  type DeviceCheckStatus,
  type DevicePlatform,
} from "@comp/core/compliance";
import {
  readClamav,
  readLinuxDiskEncryption,
  readLinuxScreenLock,
  verifyLinuxFirewall,
} from "./readers-linux.ts";
import {
  readBitLocker,
  readDefender,
  readFirewallProfiles,
  readMacFirewall,
  readMinimumPasswordLength,
  readWindowsScreenLock,
  verifyFileVault,
} from "./readers-mac-windows.ts";
import {
  type ClaimVerdict,
  COMMAND_MAX,
  OBSERVED_FUTURE_MS,
  OBSERVED_PAST_MS,
  OUTPUT_MAX,
  type StoredCheck,
  UNVERIFIABLE,
  verifyMeasured,
} from "./verdict-claims.ts";

/**
 * How the API judges a check-in (spec 9.6), ported from comp-neo's `device-check-verdict.ts`. The
 * device's report is trusted: each rule is a consistency check of the claim against the command
 * output the agent sends, not proof of the machine's state. A pass never survives an exit code
 * the tool does not use for success, and output a rule cannot anchor on is `unverifiable`. Every
 * expected check gets a result, so an earlier pass never stands in for a later failed read.
 * `os_up_to_date` is judged here from the reported OS version, never by the agent.
 */

export type { ClaimVerdict, StoredCheck } from "./verdict-claims.ts";

// ─── Rules ───────────────────────────────────────────────────────────────────────────────────

/** One reportable check on one or more platforms: how its claim is confirmed. */
interface CheckRule {
  readonly kind: DeviceCheckKind;
  readonly platforms: readonly DevicePlatform[];
  readonly verify: (claim: DeviceCheckClaim) => ClaimVerdict;
}

/** The checks the API has a rule for, one rule per check and platform. */
export const CHECK_RULES: readonly CheckRule[] = [
  { kind: "disk_encryption", platforms: ["macos"], verify: verifyFileVault },
  {
    kind: "firewall",
    platforms: ["macos"],
    verify: (claim) => verifyMeasured(claim, { read: readMacFirewall }),
  },
  {
    kind: "disk_encryption",
    platforms: ["windows"],
    verify: (claim) => verifyMeasured(claim, { read: readBitLocker }),
  },
  {
    kind: "antivirus",
    platforms: ["windows"],
    verify: (claim) => verifyMeasured(claim, { read: readDefender }),
  },
  {
    kind: "firewall",
    platforms: ["windows"],
    verify: (claim) => verifyMeasured(claim, { read: readFirewallProfiles }),
  },
  {
    kind: "screen_lock",
    platforms: ["windows"],
    verify: (claim) => verifyMeasured(claim, { read: readWindowsScreenLock }),
  },
  {
    kind: "password_policy",
    platforms: ["windows"],
    verify: (claim) => verifyMeasured(claim, { read: readMinimumPasswordLength }),
  },
  {
    kind: "disk_encryption",
    platforms: ["linux"],
    verify: (claim) => verifyMeasured(claim, { read: readLinuxDiskEncryption }),
  },
  { kind: "firewall", platforms: ["linux"], verify: verifyLinuxFirewall },
  {
    kind: "screen_lock",
    platforms: ["linux"],
    verify: (claim) => verifyMeasured(claim, { read: readLinuxScreenLock }),
  },
  {
    kind: "antivirus",
    platforms: ["linux"],
    // systemctl answers 3 for inactive and failed.
    verify: (claim) => verifyMeasured(claim, { read: readClamav, failExitCodes: [3] }),
  },
];

// ─── OS up to date ───────────────────────────────────────────────────────────────────────────

/**
 * The oldest OS release still supported by its vendor. macOS: the current major release and the
 * two before it. Windows: the Windows 11 releases still in servicing, by build number. Linux
 * distributions differ too much to judge from a kernel version, so Linux has no rule.
 */
export const MINIMUM_OS: Readonly<Partial<Record<DevicePlatform, number>>> = {
  macos: 15,
  windows: 26100,
};

/**
 * The comparable number of a reported OS version: the major version of `sw_vers -productVersion`
 * (`15.2`), or the build of a Windows release (`10.0.26100`). Null when the text is neither.
 */
export function osNumber(platform: DevicePlatform, version: string) {
  if (platform === "macos") {
    const major = /^(\d{1,3})(?:\.\d+){0,2}$/.exec(version.trim())?.[1];

    return major === undefined ? null : Number.parseInt(major, 10);
  }

  if (platform === "windows") {
    const build = /^10\.0\.(\d{5,6})(?:\.\d+)?$/.exec(version.trim())?.[1];

    return build === undefined ? null : Number.parseInt(build, 10);
  }

  return null;
}

/** Whether the reported OS is a release its vendor still supports. */
export function judgeOsVersion(platform: DevicePlatform, version: string): ClaimVerdict {
  const minimum = MINIMUM_OS[platform];
  const value = osNumber(platform, version);

  if (minimum === undefined || value === null) return UNVERIFIABLE;

  return value >= minimum
    ? { status: "pass", reason: "enabled" }
    : { status: "fail", reason: "disabled" };
}

/**
 * The checks the API expects on every check-in from a platform, in the order of
 * `DEVICE_CHECK_KINDS`: the kinds with a rule, and `os_up_to_date` where the OS can be judged.
 */
export function expectedChecks(platform: DevicePlatform): DeviceCheckKind[] {
  return DEVICE_CHECK_KINDS.filter((kind) =>
    kind === "os_up_to_date"
      ? MINIMUM_OS[platform] !== undefined
      : CHECK_RULES.some((rule) => rule.kind === kind && rule.platforms.includes(platform)),
  );
}

/** One claim against its rule; a claim with no rule for the platform is unverifiable. */
export function verifyClaim(claim: DeviceCheckClaim, platform: DevicePlatform): ClaimVerdict {
  const rule = CHECK_RULES.find(
    (candidate) => candidate.kind === claim.kind && candidate.platforms.includes(platform),
  );

  return rule ? rule.verify(claim) : UNVERIFIABLE;
}

/**
 * The agent's observation time when it lies between a day before and five minutes after the
 * server's clock; otherwise the server's own time.
 */
export function clampObservedAt(observedAt: string, now: Date) {
  const observed = new Date(observedAt).getTime();

  if (
    Number.isNaN(observed) ||
    observed < now.getTime() - OBSERVED_PAST_MS ||
    observed > now.getTime() + OBSERVED_FUTURE_MS
  ) {
    return now;
  }

  return new Date(observed);
}

/** The whole expected set for one check-in: every expected check gets a result. */
export function verdictOf(
  claims: readonly DeviceCheckClaim[],
  platform: DevicePlatform,
  osVersion: string,
  now: Date,
): StoredCheck[] {
  const byKind = new Map(claims.map((claim) => [claim.kind, claim]));

  return expectedChecks(platform).map((kind): StoredCheck => {
    if (kind === "os_up_to_date") {
      const judged = judgeOsVersion(platform, osVersion);

      return {
        kind,
        status: judged.status,
        reason: judged.reason,
        observedAt: now,
        command: null,
        output: osVersion.slice(0, OUTPUT_MAX),
      };
    }

    const claim = byKind.get(kind);

    if (!claim) {
      return {
        kind,
        status: "unknown",
        reason: "not_reported",
        observedAt: now,
        command: null,
        output: null,
      };
    }

    const verdict = verifyClaim(claim, platform);

    return {
      kind,
      status: verdict.status,
      reason: verdict.reason,
      observedAt: clampObservedAt(claim.observed_at, now),
      command: claim.evidence.command.slice(0, COMMAND_MAX),
      output: claim.evidence.stdout.slice(0, OUTPUT_MAX),
    };
  });
}

/**
 * The device's status: any fail is a fail, every expected check passing is a pass, and anything
 * else is unknown. No checks is no evidence, never a pass.
 */
export function overallStatus(checks: readonly { readonly status: DeviceCheckStatus }[]) {
  if (checks.some((check) => check.status === "fail")) return "fail" as const;

  if (checks.length === 0) return "unknown" as const;

  return checks.every((check) => check.status === "pass")
    ? ("pass" as const)
    : ("unknown" as const);
}
