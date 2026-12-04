import { accessSync, constants, statSync } from "node:fs";
import path from "node:path";
import { GNOME_SCREEN_LOCK_HINT } from "../../shared/constants.ts";
import {
  describeSession,
  detectActiveDesktop,
  type DesktopEnvironment,
  type LinuxDesktop,
} from "../../shared/desktop-environment.ts";
import type { CheckReason, CheckResult } from "../../shared/types.ts";
import {
  checkResult,
  type CheckVerdict,
  unansweredReason,
  toSummaryEvidence,
  toUnmeasuredEvidence,
} from "../evidence.ts";
import type { ExecOutcome } from "../exec.ts";
import type { CheckContext, CheckDefinition } from "../types.ts";

/**
 * The keys this check reads, as the evidence records it.
 *
 * The three reads name two schema paths and would run past the 100-character command the evidence
 * stores, so the summary names the keys the way the Windows screen-lock check names its registry
 * values: `lock-enabled` and `lock-delay` are in `org.gnome.desktop.screensaver`, and
 * `idle-delay` is in `org.gnome.desktop.session`.
 */
export const SCREEN_LOCK_COMMAND = "gsettings get lock-enabled, idle-delay, lock-delay";

export const GSETTINGS_PATH = "/usr/bin/gsettings";

const LOCK_ENABLED_ARGS: readonly string[] = [
  "get",
  "org.gnome.desktop.screensaver",
  "lock-enabled",
];

const IDLE_DELAY_ARGS: readonly string[] = ["get", "org.gnome.desktop.session", "idle-delay"];

/** GNOME blanks at the idle delay, then waits this long before it locks the session. */
const LOCK_DELAY_ARGS: readonly string[] = ["get", "org.gnome.desktop.screensaver", "lock-delay"];

/** Each value is local; three reads this long are stuck, not slow. */
export const SCREEN_LOCK_TIMEOUT_MS = 10_000;

/** The longest idle time, in seconds, that still counts as locking promptly. */
export const MAX_IDLE_DELAY_SECONDS = 300;

/** The longest wait, in seconds, between the screen blanking and the session locking. */
export const MAX_LOCK_DELAY_SECONDS = 60;

/** `gsettings` prints `true` or `false` for a boolean key. */
const LOCK_ENABLED = /^(true|false)$/i;

/** `gsettings` prints a uint32 key as `uint32 300`, with 0 meaning "never". */
const UINT32_VALUE = /^uint32\s+(\d+)$/i;

/** The values this check reads, as evidence and as the rule see them. */
export interface ScreenLockValues {
  readonly lockEnabled: boolean | null;
  readonly idleDelaySeconds: number | null;
  readonly lockDelaySeconds: number | null;
}

/**
 * The session variables `gsettings` needs to read the session's own configuration.
 *
 * The agent runs inside the person's own session, so these are already in the environment the
 * runner hands to checks, but the exec runner gives a child nothing except a fixed PATH. Without
 * the bus address `gsettings` cannot read the session's values and every GNOME machine would
 * report unknown. The configuration directory is forwarded too: a session that moved it reads its
 * settings from that database, and measuring the default one would report the wrong session. Named
 * variables are forwarded, never the whole environment, and none can name a program.
 */
function sessionEnvironment(env: DesktopEnvironment) {
  const variables: Record<string, string> = {};

  const bus = env.DBUS_SESSION_BUS_ADDRESS;

  const runtime = env.XDG_RUNTIME_DIR;

  const config = env.XDG_CONFIG_HOME;

  const profile = env.DCONF_PROFILE;

  if (bus !== undefined) variables.DBUS_SESSION_BUS_ADDRESS = bus;

  if (runtime !== undefined) variables.XDG_RUNTIME_DIR = runtime;

  if (config !== undefined) variables.XDG_CONFIG_HOME = config;

  if (profile !== undefined) variables.DCONF_PROFILE = profile;

  return variables;
}

/** The file a session's `DCONF_PROFILE` names: an absolute path, or a name under the profile directory. */
function dconfProfilePath(profile: string): string {
  return path.isAbsolute(profile) ? profile : `/etc/dconf/profile/${profile}`;
}

/**
 * Whether the dconf profile the session selected can be read.
 *
 * A profile `gsettings` cannot read is not the profile the session applies: the child would fall
 * back to the default and measure a different database, so the check reports unknown instead of
 * a value that may not be the session's.
 */
function dconfProfileReadable(profile: string): boolean {
  const file = dconfProfilePath(profile);

  try {
    if (!statSync(file).isFile()) return false;

    accessSync(file, constants.R_OK);

    return true;
  } catch {
    return false;
  }
}

function readLockEnabled(outcome: ExecOutcome): boolean | null {
  const match = LOCK_ENABLED.exec(outcome.stdout.trim());
  const raw = match?.[1];

  if (raw === undefined) return null;

  return raw.toLowerCase() === "true";
}

function readUint32(outcome: ExecOutcome): number | null {
  const match = UINT32_VALUE.exec(outcome.stdout.trim());
  const raw = match?.[1];

  if (raw === undefined) return null;

  const value = Number.parseInt(raw, 10);

  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * The verdict for one set of GNOME screen-lock values.
 *
 * `lock-enabled` false is a measured `fail`. An idle delay above 300 s is a `fail`, and so is a
 * lock delay above 60 s: GNOME blanks at the idle delay and locks the session only after the lock
 * delay, so the session stays open for the sum of the two. A delay of 0 means the session never
 * blanks, which is not a pass; the contract does not name it a fail, so it stays `unknown`. A
 * missing lock delay is unreadable, not prompt, so it can never be a pass either.
 */
export function decideScreenLock(values: ScreenLockValues): CheckVerdict {
  if (values.lockEnabled === false) {
    return { status: "fail", reason: "disabled" };
  }

  if (values.lockEnabled === null) {
    return { status: "unknown", reason: "empty_output" };
  }

  const idleDelay = values.idleDelaySeconds;

  if (idleDelay === null || idleDelay === 0) {
    return { status: "unknown", reason: "empty_output" };
  }

  if (idleDelay > MAX_IDLE_DELAY_SECONDS) {
    return { status: "fail", reason: "disabled" };
  }

  const lockDelay = values.lockDelaySeconds;

  if (lockDelay === null) {
    return { status: "unknown", reason: "empty_output" };
  }

  if (lockDelay > MAX_LOCK_DELAY_SECONDS) {
    return { status: "fail", reason: "disabled" };
  }

  return { status: "pass", reason: "enabled" };
}

/**
 * The result for a session whose selected dconf profile cannot be read.
 *
 * `gsettings` would read the default profile instead, which is not the one the session applies;
 * measuring it could report a lock the session does not enforce, so the check stays unknown.
 */
export function unmeasuredProfileResult(profile: string, observedAt: string): CheckResult {
  const evidence = toUnmeasuredEvidence(
    SCREEN_LOCK_COMMAND,
    JSON.stringify({ desktop: "gnome", dconfProfile: profile }),
    `the session's dconf profile cannot be read: ${profile}`,
  );

  return checkResult("screen_lock", "unknown", "empty_output", evidence, observedAt);
}

/**
 * The result for a session whose screen lock this check cannot read.
 *
 * The contract's reads are GNOME keys, and on a KDE session the same keys still answer with
 * GNOME's compiled default, which is not the setting the person has. Recording the desktop and
 * reporting `unknown` is the only answer that is not a guess.
 */
export function unmeasuredDesktopResult(
  desktop: LinuxDesktop | null,
  session: string | null,
  observedAt: string,
): CheckResult {
  const evidence = toUnmeasuredEvidence(
    SCREEN_LOCK_COMMAND,
    JSON.stringify({ desktop }),
    `the session is not GNOME${session === null ? "" : `: ${session}`}`,
  );

  return checkResult("screen_lock", "unknown", "empty_output", evidence, observedAt);
}

/**
 * Turns the three GNOME reads into the tri-state result.
 *
 * The evidence is one JSON summary, because the API stores one output per check. A read that
 * never answered decides the result first, so an unreadable key is never mistaken for a value.
 */
export function parseScreenLock(
  outcomes: readonly [ExecOutcome, ExecOutcome, ExecOutcome],
  observedAt: string,
): CheckResult {
  const [lockOutcome, delayOutcome, lockDelayOutcome] = outcomes;

  const values: ScreenLockValues = {
    lockEnabled: readLockEnabled(lockOutcome),
    idleDelaySeconds: readUint32(delayOutcome),
    lockDelaySeconds: readUint32(lockDelayOutcome),
  };

  const evidence = toSummaryEvidence(
    SCREEN_LOCK_COMMAND,
    outcomes,
    JSON.stringify({
      desktop: "gnome",
      lockEnabled: values.lockEnabled,
      idleDelaySeconds: values.idleDelaySeconds,
      lockDelaySeconds: values.lockDelaySeconds,
    }),
  );

  for (const outcome of outcomes) {
    const unanswered = unansweredReason(outcome);

    if (unanswered !== null) {
      return checkResult("screen_lock", "unknown", unanswered, evidence, observedAt);
    }
  }

  const decision = decideScreenLock(values);

  return checkResult("screen_lock", decision.status, decision.reason, evidence, observedAt);
}

const COULD_NOT_READ =
  "We could not read the screen lock settings on this desktop. Restart the agent or contact your admin.";

const SENTENCES: Record<CheckReason, string> = {
  enabled: "The screen locks after a short time away.",
  disabled: "The screen does not lock when you step away.",
  command_failed: COULD_NOT_READ,
  permission_denied: COULD_NOT_READ,
  unrecognized_output: COULD_NOT_READ,
  empty_output: COULD_NOT_READ,
  timed_out: "Reading the screen lock settings took too long.",
};

/** GNOME's screen lock, the only Linux desktop whose reads the contract defines. */
export const linuxScreenLock: CheckDefinition = {
  type: "screen_lock",
  platforms: ["linux"],
  label: "Screen lock",
  command: SCREEN_LOCK_COMMAND,
  timeoutMs: SCREEN_LOCK_TIMEOUT_MS,

  async run(context: CheckContext): Promise<CheckResult> {
    const observedAt = context.now().toISOString();
    const desktop = detectActiveDesktop(context.env);
    const session = describeSession(context.env);

    if (desktop !== "gnome") {
      return unmeasuredDesktopResult(desktop, session, observedAt);
    }

    const profile = context.env.DCONF_PROFILE;

    if (profile !== undefined && !dconfProfileReadable(profile)) {
      return unmeasuredProfileResult(profile, observedAt);
    }

    const env = sessionEnvironment(context.env);

    const outcomes = await Promise.all([
      context.exec(GSETTINGS_PATH, LOCK_ENABLED_ARGS, {
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
        signal: context.signal,
        env,
      }),
      context.exec(GSETTINGS_PATH, IDLE_DELAY_ARGS, {
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
        signal: context.signal,
        env,
      }),
      context.exec(GSETTINGS_PATH, LOCK_DELAY_ARGS, {
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
        signal: context.signal,
        env,
      }),
    ]);

    return parseScreenLock(outcomes, observedAt);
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
    label: "Open lock screen settings",
    sentence: "Set the screen to lock after 5 minutes or less.",
    settingsUrls: [GNOME_SCREEN_LOCK_HINT],
  },
};
