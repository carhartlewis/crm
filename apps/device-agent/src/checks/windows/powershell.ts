import { windowsSystemRoot } from "../exec.ts";

/**
 * The one PowerShell every Windows check runs.
 *
 * `-NoProfile` keeps a profile script out of the measurement, and `-NonInteractive` stops a
 * cmdlet from waiting on a console that is never there. The script is one argv element, so
 * PowerShell parses it and no shell does. The path is absolute, and System32 seen from the 64-bit
 * agent is the 64-bit directory, which is where the cmdlets these checks read live.
 *
 * The path is resolved when a check runs, from the system root the agent was started with, so a
 * Windows installed on another drive still finds its own PowerShell.
 */
export function powershellPath(): string {
  return `${windowsSystemRoot()}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

/** The flags every run carries, in this order. */
export const POWERSHELL_FLAGS = ["-NoProfile", "-NonInteractive", "-Command"] as const;

/** The arguments for one script. */
export function powershellArgs(script: string): string[] {
  return [...POWERSHELL_FLAGS, script];
}
