import type { DeviceCheckClaim } from "@comp/core/api";
import { Schema } from "effect";
import {
  agentFailureReason,
  type ClaimVerdict,
  decodeJson,
  type Measurement,
  Seconds,
  UNVERIFIABLE,
} from "./verdict-claims.ts";

/** The evidence readers of macOS and Windows checks (spec 9.6). */

// ─── macOS ───────────────────────────────────────────────────────────────────────────────────

/** A line that is exactly `FileVault is On.`, case-insensitive, period optional. */
const FILEVAULT_ON_LINE = /^FileVault is On\.?$/im;

/**
 * The whole output is exactly `FileVault is Off.`. Off with more lines, such as deferred
 * enablement that turns FileVault on at the next login, is not a measured fail.
 */
const FILEVAULT_OFF_LINE = /^FileVault is Off\.?$/i;

const FILEVAULT_ON_ANYWHERE = /FileVault is On/i;

const FILEVAULT_OFF_ANYWHERE = /FileVault is Off/i;

/** FileVault from `fdesetup status`: an On line with no Off line, or exactly Off. */
export function verifyFileVault(claim: DeviceCheckClaim): ClaimVerdict {
  const stdout = claim.evidence.stdout.trim();

  if (claim.status === "pass") {
    return claim.evidence.exit_code === 0 &&
      FILEVAULT_ON_LINE.test(stdout) &&
      !FILEVAULT_OFF_ANYWHERE.test(stdout)
      ? { status: "pass", reason: "enabled" }
      : UNVERIFIABLE;
  }

  if (claim.status === "fail") {
    return FILEVAULT_OFF_LINE.test(stdout) && !FILEVAULT_ON_ANYWHERE.test(stdout)
      ? { status: "fail", reason: "disabled" }
      : UNVERIFIABLE;
  }

  return { status: "unknown", reason: agentFailureReason(claim.reason) };
}

/**
 * The application firewall from `socketfilterfw --getglobalstate`: `Firewall is enabled.
 * (State = 1)` or `(State = 2)` passes, `Firewall is disabled. (State = 0)` fails.
 */
export function readMacFirewall(stdout: string): Measurement {
  const state = /\(State\s*=\s*(\d)\)/i.exec(stdout)?.[1];

  if (state === "1" || state === "2") return /enabled/i.test(stdout) ? "pass" : null;

  if (state === "0") return /disabled/i.test(stdout) ? "fail" : null;

  return null;
}

// ─── Windows ─────────────────────────────────────────────────────────────────────────────────

/** `On` or `1`, and `Off` or `0`, as the only significant line of the output. */
export function readBitLocker(stdout: string): Measurement {
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");

  if (lines.length !== 1) return null;

  const value = lines[0]?.toLowerCase();

  if (value === "1" || value === "on") return "pass";

  if (value === "0" || value === "off") return "fail";

  return null;
}

const DefenderStatus = Schema.Struct({
  RealTimeProtectionEnabled: Schema.Boolean,
  AntivirusSignatureAge: Schema.optional(Schema.NullOr(Schema.Number)),
});

/**
 * Defender's own report: real-time protection on, signatures at most seven days old. Real-time
 * off is a measured fail on its own; a missing or negative age is never a pass.
 */
export function readDefender(stdout: string): Measurement {
  const data = decodeJson(stdout, DefenderStatus);

  if (data === null) return null;

  const age = data.AntivirusSignatureAge ?? null;

  if (!data.RealTimeProtectionEnabled) return "fail";

  if (age !== null && age > 7) return "fail";

  return age !== null && age >= 0 ? "pass" : null;
}

const FirewallProfile = Schema.Struct({ Name: Schema.String, Enabled: Schema.Boolean });

/** One profile serializes as one object; several as an array. */
const FirewallProfiles = Schema.Union([Schema.Array(FirewallProfile), FirewallProfile]);

/** Every firewall profile enabled. An empty or unreadable list is not "every". */
export function readFirewallProfiles(stdout: string): Measurement {
  const data = decodeJson(stdout, FirewallProfiles);

  if (data === null) return null;

  const entries = Array.isArray(data) ? data : [data];

  if (entries.length === 0) return null;

  return entries.every((entry) => entry.Enabled) ? "pass" : "fail";
}

const Flag = Schema.optional(Schema.NullOr(Schema.Literals([0, 1])));

const WindowsPolicyScreenSaver = Schema.Struct({
  ScreenSaveTimeOut: Seconds,
  ScreenSaverIsSecure: Flag,
  ScreenSaveActive: Flag,
});

const WindowsScreenLock = Schema.Struct({
  InactivityTimeoutSecs: Seconds,
  ScreenSaveTimeOut: Seconds,
  ScreenSaverIsSecure: Flag,
  ScreenSaveActive: Flag,
  Policy: Schema.optional(Schema.NullOr(WindowsPolicyScreenSaver)),
});

/**
 * The Windows screen lock. A positive machine inactivity limit applies: 300 seconds or less
 * passes. Otherwise the screensaver decides, the Group Policy value over the user's own: off
 * fails, no timeout is unknown, and a timeout of 300 seconds or less passes only when secure.
 */
export function readWindowsScreenLock(stdout: string): Measurement {
  const data = decodeJson(stdout, WindowsScreenLock);

  if (data === null) return null;

  const inactivity = data.InactivityTimeoutSecs ?? null;
  const policy = data.Policy ?? null;
  const screenSave = policy?.ScreenSaveTimeOut ?? data.ScreenSaveTimeOut ?? null;
  const secure = policy?.ScreenSaverIsSecure ?? data.ScreenSaverIsSecure ?? null;
  const active = policy?.ScreenSaveActive ?? data.ScreenSaveActive ?? null;

  if (inactivity !== null && inactivity > 0) return inactivity <= 300 ? "pass" : "fail";

  if (screenSave === null || screenSave <= 0) return null;

  if (screenSave > 300) return "fail";

  // A configured timeout does not lock a screen saver that is turned off.
  if (active === 0) return "fail";

  if (active === null || secure === null) return null;

  return secure === 1 ? "pass" : "fail";
}

const MINIMUM_PASSWORD_LENGTH = /^Minimum password length:\s*(\d+)\s*$/im;

/** A localized `net accounts` prints the same table: its fourth line is the minimum length. */
const LOCALIZED_MINIMUM_LENGTH_LINE = 3;

const LOCALIZED_VALUE = /:\s*(\d+)\s*$/;

/** A minimum password length of at least 8 from `net accounts`. */
export function readMinimumPasswordLength(stdout: string): Measurement {
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim() !== "");

  const value =
    MINIMUM_PASSWORD_LENGTH.exec(stdout)?.[1] ??
    LOCALIZED_VALUE.exec(lines[LOCALIZED_MINIMUM_LENGTH_LINE] ?? "")?.[1];

  if (value === undefined) return null;

  return Number.parseInt(value, 10) >= 8 ? "pass" : "fail";
}
