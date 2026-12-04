import { statSync } from "node:fs";
import type { CheckReason, CheckResult } from "../../shared/types.ts";
import {
  checkResult,
  type CheckVerdict,
  unansweredReason,
  toSummaryEvidence,
} from "../evidence.ts";
import { windowsSystemRoot, type ExecOutcome } from "../exec.ts";
import type { CheckContext, CheckDefinition } from "../types.ts";

/** The command this check runs, as the evidence records it. */
export const SCREEN_LOCK_COMMAND =
  "reg query InactivityTimeoutSecs, screensaver values and SCRNSAVE.EXE";

/** The registry tool under the installed system root. */
export function regPath(): string {
  return `${windowsSystemRoot()}\\System32\\reg.exe`;
}

/** The machine policy: Windows enforces this idle limit when it is set. */
export const POLICY_KEY = "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System";

/** The per-user screensaver settings that apply when a Group Policy does not override them. */
export const DESKTOP_KEY = "HKCU\\Control Panel\\Desktop";

/**
 * The Group Policy screensaver settings a managed PC enforces instead of the user's own.
 *
 * A value present in this key wins over the same value in `DESKTOP_KEY`; a value it does not set
 * falls back to the user's, so a policy that sets only the timeout still leaves the other two
 * settings to the person.
 */
export const DESKTOP_POLICY_KEY =
  "HKCU\\Software\\Policies\\Microsoft\\Windows\\Control Panel\\Desktop";

export const POLICY_TIMEOUT_VALUE = "InactivityTimeoutSecs";

export const SCREENSAVER_TIMEOUT_VALUE = "ScreenSaveTimeOut";

export const SCREENSAVER_SECURE_VALUE = "ScreenSaverIsSecure";

/** Whether Windows runs the screensaver at all. A short timeout on a disabled one locks nothing. */
export const SCREENSAVER_ACTIVE_VALUE = "ScreenSaveActive";

/**
 * The program Windows launches when the idle timeout expires.
 *
 * `ScreenSaveActive` and the timeout say a screensaver should run; this value names the file that
 * has to exist for it to run. A value that points at nothing locks no session.
 */
export const SCREENSAVER_EXECUTABLE_VALUE = "SCRNSAVE.EXE";

/** Each value is local; nine reads this long are stuck, not slow. */
export const SCREEN_LOCK_TIMEOUT_MS = 10_000;

/** The longest idle time, in seconds, that still counts as locking promptly. */
export const MAX_LOCK_TIMEOUT_SECONDS = 300;

/**
 * One value as `reg query` prints it: `    ScreenSaveTimeOut    REG_SZ    600`.
 *
 * The type column is required, so a line that names another value cannot be decoded here.
 * `reg query` prints a REG_DWORD in hex, which `toSeconds` decodes.
 */
const POLICY_TIMEOUT_LINE = /^\s*InactivityTimeoutSecs\s+REG_\w+\s+(\S+)\s*$/im;

const SCREENSAVER_TIMEOUT_LINE = /^\s*ScreenSaveTimeOut\s+REG_\w+\s+(\S+)\s*$/im;

const SCREENSAVER_SECURE_LINE = /^\s*ScreenSaverIsSecure\s+REG_\w+\s+(\S+)\s*$/im;

const SCREENSAVER_ACTIVE_LINE = /^\s*ScreenSaveActive\s+REG_\w+\s+(\S+)\s*$/im;

/** A program path is the rest of the line: it can contain spaces, unlike the numeric values. */
const SCREENSAVER_EXECUTABLE_LINE = /^\s*SCRNSAVE\.EXE\s+REG_\w+\s+(.+?)\s*$/im;

/**
 * The screensaver program, as the registry names it and as the file system answers.
 *
 * The Group Policy key wins over the user's own value, like the three screensaver settings. `null`
 * means no key names a program, and an unresolved path (`%USERPROFILE%\x.scr`) is `null` too:
 * the check cannot say the program runs, so it cannot pass on it.
 */
export interface ScreenSaverProgram {
  readonly executable: string | null;
  readonly exists: boolean | null;
}

/** No program was read: a pass that depends on a screensaver cannot rest on it. */
export const UNVERIFIED_SCREEN_SAVER: ScreenSaverProgram = {
  executable: null,
  exists: null,
};

/** The values this check reads, as evidence and as the rule see them. */
export interface ScreenLockValues {
  /** `InactivityTimeoutSecs`, the machine inactivity limit. */
  readonly policyTimeoutSeconds: number | null;
  /** The Group Policy screensaver values, which win over the user's own when present. */
  readonly policyScreensaverTimeoutSeconds: number | null;
  readonly policyScreenSaverIsSecure: number | null;
  readonly policyScreenSaverActive: number | null;
  readonly screensaverTimeoutSeconds: number | null;
  readonly screenSaverIsSecure: number | null;
  readonly screenSaverActive: number | null;
}

/** The seven reads: the machine limit, the policy screensaver key and the user screensaver key. */
export type ScreenLockReads = readonly [
  ExecOutcome,
  ExecOutcome,
  ExecOutcome,
  ExecOutcome,
  ExecOutcome,
  ExecOutcome,
  ExecOutcome,
];

/** Decodes a registry value into whole seconds, hex or decimal, or null when it is neither. */
function toSeconds(raw: string): number | null {
  const text = raw.trim();
  const hex = /^0x[0-9a-f]+$/i.test(text);

  const value = hex ? Number.parseInt(text.slice(2), 16) : Number.parseInt(text, 10);

  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** The value in one read's output, or null when that read did not print one. */
function readSeconds(outcome: ExecOutcome, line: RegExp): number | null {
  const match = line.exec(outcome.stdout);
  const raw = match?.[1];

  return raw === undefined ? null : toSeconds(raw);
}

/** The program path in one read's output, or null when it printed none. */
function readExecutable(outcome: ExecOutcome): string | null {
  const raw = SCREENSAVER_EXECUTABLE_LINE.exec(outcome.stdout)?.[1];

  if (raw === undefined) return null;

  const path = raw.replace(/^"(.*)"$/, "$1").trim();

  return path === "" ? null : path;
}

/** The effective `SCRNSAVE.EXE`: a Group Policy value wins over the user's own. */
export function readScreenSaverExecutable(policy: ExecOutcome, user: ExecOutcome): string | null {
  return readExecutable(policy) ?? readExecutable(user);
}

/**
 * Whether the program a registry value names is a file on this PC.
 *
 * A `REG_EXPAND_SZ` value can name the Windows directory, so that one variable is expanded; any
 * other one leaves the path unresolved, which is unknown rather than a missing program.
 */
function executableExists(executable: string | null): boolean | null {
  if (executable === null) return null;

  const path = executable.replace(/%SystemRoot%|%windir%/gi, windowsSystemRoot());

  if (/%[A-Za-z_][A-Za-z0-9_]*%/.test(path)) return null;

  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** What the seven reads answered, whether or not each one printed a value. */
export function readScreenLockValues(outcomes: ScreenLockReads): ScreenLockValues {
  const [policy, policyTimeout, policySecure, policyActive, timeout, secure, active] = outcomes;

  return {
    policyTimeoutSeconds: readSeconds(policy, POLICY_TIMEOUT_LINE),
    policyScreensaverTimeoutSeconds: readSeconds(policyTimeout, SCREENSAVER_TIMEOUT_LINE),
    policyScreenSaverIsSecure: readSeconds(policySecure, SCREENSAVER_SECURE_LINE),
    policyScreenSaverActive: readSeconds(policyActive, SCREENSAVER_ACTIVE_LINE),
    screensaverTimeoutSeconds: readSeconds(timeout, SCREENSAVER_TIMEOUT_LINE),
    screenSaverIsSecure: readSeconds(secure, SCREENSAVER_SECURE_LINE),
    screenSaverActive: readSeconds(active, SCREENSAVER_ACTIVE_LINE),
  };
}

/**
 * The verdict for one set of registry values.
 *
 * `InactivityTimeoutSecs` is the machine policy: when it is a non-zero value it is what Windows
 * enforces, and the screensaver settings do not decide the lock. Otherwise the screensaver
 * applies, and Windows locks on resume only when the screensaver runs (`ScreenSaveActive` is 1),
 * its timeout is short and `ScreenSaverIsSecure` is 1. Each of those three values comes from the
 * Group Policy key when it sets one, and from the user's own key otherwise.
 *
 * The contract names two failing states: a readable timeout above 300 s, and a secure screensaver
 * of 0. A machine with no timeout configured, a zero one, or a disabled screensaver never locks on
 * its own, which is not a pass; the contract does not name those states either, so they stay
 * `unknown` rather than becoming a failure this check did not measure.
 */
export function decideScreenLock(
  values: ScreenLockValues,
  program: ScreenSaverProgram = UNVERIFIED_SCREEN_SAVER,
): CheckVerdict {
  const policy = values.policyTimeoutSeconds;

  if (policy !== null && policy > 0) {
    const prompt = policy <= MAX_LOCK_TIMEOUT_SECONDS;

    return prompt ? { status: "pass", reason: "enabled" } : { status: "fail", reason: "disabled" };
  }

  // A policy value wins over the user's own; a policy that sets nothing falls back to it.
  const timeout = values.policyScreensaverTimeoutSeconds ?? values.screensaverTimeoutSeconds;

  const active = values.policyScreenSaverActive ?? values.screenSaverActive;

  const secure = values.policyScreenSaverIsSecure ?? values.screenSaverIsSecure;

  if (timeout === null || timeout <= 0) {
    return { status: "unknown", reason: "empty_output" };
  }

  if (timeout > MAX_LOCK_TIMEOUT_SECONDS) {
    return { status: "fail", reason: "disabled" };
  }

  // A screensaver that does not run never locks the session, whatever its timeout says.
  if (active === 0) {
    return { status: "fail", reason: "disabled" };
  }

  if (active !== 1) {
    return { status: "unknown", reason: "empty_output" };
  }

  if (secure === 1) {
    // The timeout only locks a screensaver Windows can launch. A program that is absent or
    // points at no file leaves the session open, which is not a pass; the contract does not name
    // this state, so it stays unknown, exactly as the server rule reads it.
    return program.exists === true
      ? { status: "pass", reason: "enabled" }
      : { status: "unknown", reason: "empty_output" };
  }

  if (secure === 0) {
    return { status: "fail", reason: "disabled" };
  }

  // The timeout applies but nothing says the lock is required on resume.
  return { status: "unknown", reason: "empty_output" };
}

/**
 * Turns the seven command outcomes into the tri-state result.
 *
 * The evidence is one JSON summary of the values, because the API stores one output per check.
 * The policy screensaver key travels beside the user's, so the API applies the same override.
 * A read that never answered decides the result first: without it, an unreadable policy value
 * would look exactly like a machine that has no policy, and those are different machines.
 */
export function parseScreenLock(
  outcomes: ScreenLockReads,
  observedAt: string,
  program: ScreenSaverProgram = UNVERIFIED_SCREEN_SAVER,
): CheckResult {
  const values = readScreenLockValues(outcomes);

  const evidence = toSummaryEvidence(
    SCREEN_LOCK_COMMAND,
    outcomes,
    JSON.stringify({
      InactivityTimeoutSecs: values.policyTimeoutSeconds,
      ScreenSaveTimeOut: values.screensaverTimeoutSeconds,
      ScreenSaverIsSecure: values.screenSaverIsSecure,
      ScreenSaveActive: values.screenSaverActive,
      ScreenSaver: program,
      Policy: {
        ScreenSaveTimeOut: values.policyScreensaverTimeoutSeconds,
        ScreenSaverIsSecure: values.policyScreenSaverIsSecure,
        ScreenSaveActive: values.policyScreenSaverActive,
      },
    }),
  );

  for (const outcome of outcomes) {
    const unanswered = unansweredReason(outcome);

    if (unanswered !== null) {
      return checkResult("screen_lock", "unknown", unanswered, evidence, observedAt);
    }
  }

  const decision = decideScreenLock(values, program);

  return checkResult("screen_lock", decision.status, decision.reason, evidence, observedAt);
}

const COULD_NOT_READ =
  "We could not read the screen lock settings. Restart the agent or contact your admin.";

const SENTENCES: Record<CheckReason, string> = {
  enabled: "Windows locks this PC after a short time away.",
  disabled: "Windows does not lock this PC soon after you step away.",
  command_failed: COULD_NOT_READ,
  permission_denied: COULD_NOT_READ,
  unrecognized_output: COULD_NOT_READ,
  empty_output: COULD_NOT_READ,
  timed_out: "Reading the screen lock settings took too long.",
};

/** The Windows lock timeout, from the machine policy and the screensaver settings. */
export const windowsScreenLock: CheckDefinition = {
  type: "screen_lock",
  platforms: ["windows"],
  label: "Screen lock",
  command: SCREEN_LOCK_COMMAND,
  timeoutMs: SCREEN_LOCK_TIMEOUT_MS,

  async run(context: CheckContext): Promise<CheckResult> {
    const observedAt = context.now().toISOString();

    const read = (value: string, key: string) =>
      context.exec(regPath(), ["query", key, "/v", value], {
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
        signal: context.signal,
      });

    // The nine reads run together: the check's budget is one timeout, not one per read.
    const [outcomes, [policyProgram, userProgram]] = await Promise.all([
      Promise.all([
        read(POLICY_TIMEOUT_VALUE, POLICY_KEY),
        read(SCREENSAVER_TIMEOUT_VALUE, DESKTOP_POLICY_KEY),
        read(SCREENSAVER_SECURE_VALUE, DESKTOP_POLICY_KEY),
        read(SCREENSAVER_ACTIVE_VALUE, DESKTOP_POLICY_KEY),
        read(SCREENSAVER_TIMEOUT_VALUE, DESKTOP_KEY),
        read(SCREENSAVER_SECURE_VALUE, DESKTOP_KEY),
        read(SCREENSAVER_ACTIVE_VALUE, DESKTOP_KEY),
      ]),
      Promise.all([
        read(SCREENSAVER_EXECUTABLE_VALUE, DESKTOP_POLICY_KEY),
        read(SCREENSAVER_EXECUTABLE_VALUE, DESKTOP_KEY),
      ]),
    ]);

    const executable = readScreenSaverExecutable(policyProgram, userProgram);

    return parseScreenLock(outcomes, observedAt, {
      executable,
      exists: executableExists(executable),
    });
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
    sentence: "Set Windows to require a sign-in after 5 minutes or less.",
    settingsUrls: ["ms-settings:lockscreen", "ms-settings:signinoptions"],
  },
};
