import type { DesktopEnvironment } from "../shared/desktop-environment.ts";
import type { CheckResult, DeviceCheckType, DevicePlatform } from "../shared/types.ts";
import type { ExecRunner } from "./exec.ts";

/** What every check gets to run with. */
export interface CheckContext {
  exec: ExecRunner;
  now: () => Date;
  /** Aborted when the check's time budget runs out or the cycle is dropped. */
  signal: AbortSignal;
  platform: DevicePlatform;
  /**
   * The session's environment, passed in rather than read by the check: `gsettings` needs the
   * session bus, and a check must not reach for the process's own environment.
   */
  env: DesktopEnvironment;
}

/**
 * The setting a failing check needs opened, and how the window offers it.
 *
 * The check declares its own way to be fixed, so a new check never adds a case to the window or
 * to the IPC surface: main validates the type and opens these URLs.
 */
export interface CheckFix {
  /** The button's words, a verb and its object: "Open FileVault settings". */
  readonly label: string;
  /** Why it matters, in one sentence, under the failing row. */
  readonly sentence: string;
  /** Where the setting lives, most specific first; main opens only system-settings URLs. */
  readonly settingsUrls: readonly string[];
}

/**
 * One check, for one or more platforms.
 *
 * A new check is a new definition in `registry.ts`. The reporter maps every `CheckResult` the
 * same way, and the window and the menu bar read `describe`, `value` and `fix`, so neither
 * changes per check.
 */
export interface CheckDefinition {
  readonly type: DeviceCheckType;
  readonly platforms: readonly DevicePlatform[];
  /** "Disk encryption (FileVault)". */
  readonly label: string;
  /** The command the evidence records when the check throws before producing its own. */
  readonly command: string;
  readonly timeoutMs: number;
  run(context: CheckContext): Promise<CheckResult>;
  /** The one sentence that says what a result means. */
  describe(result: CheckResult): string;
  /** The short right-hand column for a result: "On", "Off" or "Unknown". */
  value(result: CheckResult): string;
  /** How a person turns this setting on. A check that cannot is fixed in People, not here. */
  readonly fix?: CheckFix;
}
