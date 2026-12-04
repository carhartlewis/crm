import type { DeviceCheckClaim } from "@comp/core/api";
import {
  DEVICE_CHECK_KINDS,
  type DeviceAgentReason,
  type DeviceCheckKind,
  type DeviceCheckReason,
  type DeviceCheckStatus,
  type DevicePlatform,
} from "@comp/core/compliance";
import { Option, Schema } from "effect";

/**
 * How the API judges a check-in (spec 9.6), ported from comp-neo's `device-check-verdict.ts`. The
 * device's report is trusted: each rule is a consistency check of the claim against the command
 * output the agent sends, not proof of the machine's state. A pass never survives an exit code
 * the tool does not use for success, and output a rule cannot anchor on is `unverifiable`. Every
 * expected check gets a result, so an earlier pass never stands in for a later failed read.
 * `os_up_to_date` is judged here from the reported OS version, never by the agent.
 */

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

const OUTPUT_MAX = 2000;

const COMMAND_MAX = 100;

/** How far back an agent's observation time may lie before the server uses its own. */
const OBSERVED_PAST_MS = 24 * 60 * 60 * 1000;

/** How far ahead an agent's clock may run before the server uses its own. */
const OBSERVED_FUTURE_MS = 5 * 60 * 1000;

const UNVERIFIABLE: ClaimVerdict = { status: "unknown", reason: "unverifiable" };

/** What one evidence reader found: a measured state, or a refusal to decide. */
type Measurement = "pass" | "fail" | null;

/** The agent's failure reason, or `unrecognized_output` for anything else. */
function agentFailureReason(reason: DeviceAgentReason | undefined): DeviceCheckReason {
  return AGENT_FAILURE_REASONS.find((failure) => failure === reason) ?? "unrecognized_output";
}

/**
 * JSON evidence decoded with a schema, or null when it is not the documented shape: a value of
 * the wrong type makes the claim unverifiable rather than a guess.
 */
function decodeJson<S extends Schema.Top & { readonly DecodingServices: never }>(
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
function verifyMeasured(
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
function readMacFirewall(stdout: string): Measurement {
  const state = /\(State\s*=\s*(\d)\)/i.exec(stdout)?.[1];

  if (state === "1" || state === "2") return /enabled/i.test(stdout) ? "pass" : null;

  if (state === "0") return /disabled/i.test(stdout) ? "fail" : null;

  return null;
}

// ─── Windows ─────────────────────────────────────────────────────────────────────────────────

/** `On` or `1`, and `Off` or `0`, as the only significant line of the output. */
function readBitLocker(stdout: string): Measurement {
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
function readDefender(stdout: string): Measurement {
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
function readFirewallProfiles(stdout: string): Measurement {
  const data = decodeJson(stdout, FirewallProfiles);

  if (data === null) return null;

  const entries = Array.isArray(data) ? data : [data];

  if (entries.length === 0) return null;

  return entries.every((entry) => entry.Enabled) ? "pass" : "fail";
}

const Flag = Schema.optional(Schema.NullOr(Schema.Literals([0, 1])));
const Seconds = Schema.optional(Schema.NullOr(Schema.Number));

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
function readWindowsScreenLock(stdout: string): Measurement {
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
function readMinimumPasswordLength(stdout: string): Measurement {
  const lines = stdout.split(/\r?\n/).filter((line) => line.trim() !== "");

  const value =
    MINIMUM_PASSWORD_LENGTH.exec(stdout)?.[1] ??
    LOCALIZED_VALUE.exec(lines[LOCALIZED_MINIMUM_LENGTH_LINE] ?? "")?.[1];

  if (value === undefined) return null;

  return Number.parseInt(value, 10) >= 8 ? "pass" : "fail";
}

// ─── Linux ───────────────────────────────────────────────────────────────────────────────────

interface BlockDevice {
  readonly type?: string | undefined;
  readonly mountpoint?: string | null | undefined;
  readonly children?: readonly BlockDevice[] | undefined;
}

const BlockDevice: Schema.Codec<BlockDevice> = Schema.Struct({
  type: Schema.optional(Schema.String),
  mountpoint: Schema.optional(Schema.NullOr(Schema.String)),
  children: Schema.optional(
    Schema.Array(Schema.suspend((): Schema.Codec<BlockDevice> => BlockDevice)),
  ),
});

const Lsblk = Schema.Struct({ blockdevices: Schema.Array(BlockDevice) });

/** Records, for each node that mounts `/`, whether it or an ancestor is a crypt device. */
function walkBlockDevices(nodes: readonly BlockDevice[], underCrypt: boolean, roots: boolean[]) {
  for (const node of nodes) {
    const encrypted = underCrypt || node.type === "crypt";

    if (node.mountpoint === "/") roots.push(encrypted);

    if (node.children !== undefined) walkBlockDevices(node.children, encrypted, roots);
  }
}

/** Disk encryption from `lsblk`: the device that mounts `/` has a crypt ancestor. */
function readLinuxDiskEncryption(stdout: string): Measurement {
  const data = decodeJson(stdout, Lsblk);

  if (data === null) return null;

  const roots: boolean[] = [];

  walkBlockDevices(data.blockdevices, false, roots);

  if (roots.length === 0) return null;

  return roots.some(Boolean) ? "pass" : "fail";
}

const NFT_TABLE = /^table\s+(\S+)\s+(\S+)\s*\{$/;
const NFT_CHAIN = /^chain\s+(\S+)\s*\{$/;
const NFT_JUMP = /\b(?:jump|goto)\s+(\S+)/;

/** A quoted string inside a rule, such as a comment: its words never decide what a rule does. */
const NFT_QUOTED = /"(?:[^"\\]|\\.)*"/g;

/** A chain's hook and default policy, as `nft list ruleset` prints them. */
const NFT_HOOK_POLICY = /^type\s+\S+\s+hook\s+\S+\b.*\bpolicy\s+(accept|drop|reject)\b/;

/** A rule that drops or rejects traffic, as a standalone verdict token. */
const NFT_DROP_RULE = /(?:^|[^\w@])(?:drop|reject)\b/;

/** A queue to userspace, which decides a packet only when it cannot be bypassed. */
const NFT_QUEUE_RULE = /(?:^|[^\w@])queue\b/;

const NFT_QUEUE_BYPASS = /\bqueue\b[^\n]*\bbypass\b/;

/** A jump, goto or named object, whose name is a label rather than a verdict. */
const NFT_NAMED = /\b(?:jump|goto|name)\s+\S+/g;

function withoutNames(line: string) {
  return line.replace(NFT_NAMED, (statement) => statement.split(/\s+/, 1)[0] ?? statement);
}

function nftBlocks(rule: string) {
  const named = withoutNames(rule);

  if (NFT_DROP_RULE.test(named)) return true;

  return NFT_QUEUE_RULE.test(named) && !NFT_QUEUE_BYPASS.test(named);
}

interface NftChain {
  readonly key: string;
  hooked: boolean;
  blocks: boolean;
  readonly jumps: string[];
}

/** Splits an nft ruleset into its chains, keyed by table and name. */
function nftChains(lines: readonly string[]) {
  const chains: NftChain[] = [];
  let table = "";
  let current: NftChain | null = null;

  for (const line of lines) {
    if (line.startsWith("#")) continue;

    const tableHeader = NFT_TABLE.exec(line);

    if (tableHeader !== null) {
      table = `${tableHeader[1]}/${tableHeader[2]}`;
      current = null;
      continue;
    }

    const header = NFT_CHAIN.exec(line);

    if (header !== null) {
      current = { key: `${table}/${header[1] ?? ""}`, hooked: false, blocks: false, jumps: [] };
      chains.push(current);
      continue;
    }

    if (line === "}") {
      current = null;
      continue;
    }

    if (current === null) continue;

    const code = line.replace(NFT_QUOTED, '""');
    const hook = NFT_HOOK_POLICY.exec(code);

    if (hook !== null) {
      current.hooked = true;

      if (hook[1] !== "accept") current.blocks = true;
      continue;
    }

    const jump = NFT_JUMP.exec(code);

    if (jump !== null) {
      if (jump[1] !== undefined) current.jumps.push(`${table}/${jump[1]}`);
      continue;
    }

    if (nftBlocks(code)) current.blocks = true;
  }

  return chains;
}

/**
 * Whether an nft ruleset filters traffic: a chain packets can reach (hooked, or jumped to from
 * a reachable chain) with a blocking default policy or rule.
 */
function nftRulesetFilters(lines: readonly string[]) {
  const chains = nftChains(lines);
  const reachable = new Set(chains.filter((chain) => chain.hooked).map((chain) => chain.key));
  let grew = true;

  while (grew) {
    grew = false;

    for (const chain of chains) {
      if (!reachable.has(chain.key)) continue;

      for (const target of chain.jumps) {
        if (!reachable.has(target)) {
          reachable.add(target);
          grew = true;
        }
      }
    }
  }

  return chains.some((chain) => reachable.has(chain.key) && chain.blocks);
}

const UFW_CONFIG = /ufw\.conf/i;
const UFW_ENABLED = /^ENABLED\s*=\s*(yes|no)\s*$/im;

/** A firewalld zone that accepts every packet its rules do not match. */
const FIREWALLD_ACCEPTING_ZONE = /^zone\s+\S+\s+target:\s*ACCEPT\s*$/im;

/** The Linux firewall, from whichever tool answered: ufw, firewalld or nft. */
function readLinuxFirewall(stdout: string, command: string): Measurement {
  if (UFW_CONFIG.test(command)) {
    const enabled = UFW_ENABLED.exec(stdout)?.[1]?.toLowerCase();

    if (enabled === "yes") return "pass";

    if (enabled === "no") return "fail";

    return null;
  }

  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");

  if (lines.some((line) => /^Status:\s*active$/i.test(line))) return "pass";

  if (lines.some((line) => /^Status:\s*inactive$/i.test(line))) return "fail";

  if (lines.some((line) => /^running$/i.test(line))) {
    return FIREWALLD_ACCEPTING_ZONE.test(stdout) && /firewall-cmd/i.test(command) ? "fail" : "pass";
  }

  if (lines.some((line) => /^not running$/i.test(line))) return "fail";

  if (!/nft/i.test(command)) return null;

  return nftRulesetFilters(lines) ? "pass" : "fail";
}

/** firewall-cmd answers 252 for `not running`; nft only ever uses its success code. */
function verifyLinuxFirewall(claim: DeviceCheckClaim): ClaimVerdict {
  return verifyMeasured(claim, {
    read: readLinuxFirewall,
    failExitCodes: /nft/i.test(claim.evidence.command) ? [0] : [0, 252],
  });
}

const LinuxScreenLock = Schema.Struct({
  desktop: Schema.NullOr(Schema.String),
  lockEnabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
  idleDelaySeconds: Seconds,
  lockDelaySeconds: Seconds,
});

/**
 * The GNOME screen lock: lock on, idle delay of 300 seconds or less and a lock delay of 60
 * seconds or less. Any other desktop is unreadable here.
 */
function readLinuxScreenLock(stdout: string): Measurement {
  const data = decodeJson(stdout, LinuxScreenLock);

  if (data === null || data.desktop?.toLowerCase() !== "gnome") return null;

  const idleDelay = data.idleDelaySeconds ?? null;
  const lockDelay = data.lockDelaySeconds ?? null;

  if (data.lockEnabled === false) return "fail";

  if (data.lockEnabled !== true || idleDelay === null || idleDelay <= 0) return null;

  if (idleDelay > 300) return "fail";

  if (lockDelay === null) return null;

  return lockDelay <= 60 ? "pass" : "fail";
}

/** ClamAV's unit state from `systemctl is-active`. */
function readClamav(stdout: string): Measurement {
  const state = stdout.trim().toLowerCase();

  if (state === "active") return "pass";

  if (state === "inactive" || state === "failed") return "fail";

  return null;
}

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
