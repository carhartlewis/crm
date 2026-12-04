import { execFile } from "node:child_process";
import { Option, Schema } from "effect";

/**
 * The one way a check runs a system command.
 *
 * Absolute paths only, a fixed `PATH`, a hard timeout, no shell. It never throws: every way a
 * command can go wrong becomes a value the check can turn into `unknown`.
 */

/** Commands run with this PATH on macOS and Linux, so nothing resolves through a user directory. */
export const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

/** A Windows install path such as `C:\Windows`, never a relative one. */
const WINDOWS_ROOT = /^[A-Za-z]:\\/;

/**
 * The fixed PATH for a platform.
 *
 * Windows needs its own system directories: PowerShell loads its modules from them, and the
 * POSIX path means nothing there. The user's PATH is still not used, so a command can never be
 * replaced by a binary the person put on their path.
 */
export function systemPath(platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return SYSTEM_PATH;

  const root = windowsSystemRoot();

  return [
    `${root}\\System32`,
    root,
    `${root}\\System32\\Wbem`,
    `${root}\\System32\\WindowsPowerShell\\v1.0`,
  ].join(";");
}

/** `C:\Windows`, from the system root when it is valid and the usual path otherwise. */
export function windowsSystemRoot(): string {
  // Windows can be installed on another drive; a fixed C:\\Windows would break its system commands. Only the root is read, never PATH.
  const root = process.env.SystemRoot?.replace(/\\+$/, "");

  return root !== undefined && WINDOWS_ROOT.test(root) ? root : "C:\\Windows";
}

/**
 * The minimal environment a command runs with.
 *
 * On macOS and Linux only PATH is kept. On Windows the system root, command interpreter and
 * module path are needed as well; the user's PATH, tokens and other values are not passed on.
 */
export function systemEnvironment(platform: NodeJS.Platform = process.platform): NodeJS.ProcessEnv {
  if (platform !== "win32") return { PATH: SYSTEM_PATH };

  const root = windowsSystemRoot();

  return {
    PATH: systemPath(platform),
    SystemRoot: root,
    windir: root,
    SystemDrive: root.slice(0, 2),
    ComSpec: `${root}\\System32\\cmd.exe`,
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    PSModulePath: `${root}\\System32\\WindowsPowerShell\\v1.0\\Modules`,
  };
}

/** A drive path (`C:\…`) or a UNC path (`\\server\…`), as Windows passes to execFile. */
const WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\])/;

/** Whether a command names an absolute path on either platform. */
export function isAbsoluteCommand(command: string): boolean {
  return command.startsWith("/") || WINDOWS_ABSOLUTE.test(command);
}

export type ExecError = "timed_out" | "not_found" | "permission_denied" | "failed";

export interface ExecOutcome {
  /** The exit code, or null when the process never exited (timeout, spawn failure). */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  /** Present only when the command failed or never finished. */
  error?: ExecError;
  /** Node's error message when `error` is set. Never shown to a user as is. */
  message?: string;
}

export interface ExecOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  /**
   * Extra environment for the child, such as `DBUS_SESSION_BUS_ADDRESS` for `gsettings`.
   *
   * Merged over the fixed environment. PATH is always the fixed one: a caller cannot replace it.
   */
  env?: Readonly<Record<string, string>>;
}

export type ExecRunner = (
  command: string,
  args: readonly string[],
  options: ExecOptions,
) => Promise<ExecOutcome>;

/** A number when the process exited, a string (`ENOENT`, `EACCES`) when it never started. */
const ErrorCode = Schema.Union([Schema.Int, Schema.String]);

const decodeErrorCode = Schema.decodeUnknownOption(ErrorCode);

const decodeExitCode = Schema.decodeUnknownOption(Schema.Int);

const PERMISSION_DENIED = /not authori[sz]ed|operation not permitted|permission denied/i;

function classify(
  error: { killed?: boolean; code?: unknown; message: string; name?: string },
  stderr: string,
): ExecError {
  if (error.killed === true || error.name === "AbortError") return "timed_out";
  const code = Option.getOrNull(decodeErrorCode(error.code));

  if (code === "ENOENT") return "not_found";

  if (code === "EACCES") return "permission_denied";

  if (PERMISSION_DENIED.test(error.message) || PERMISSION_DENIED.test(stderr)) {
    return "permission_denied";
  }

  return "failed";
}

export const execRunner: ExecRunner = (command, args, options) => {
  const startedAt = performance.now();

  return new Promise((resolve) => {
    if (!isAbsoluteCommand(command)) {
      resolve({
        exitCode: null,
        stdout: "",
        stderr: "",
        durationMs: 0,
        error: "failed",
        message: `Refusing to run ${command}: commands need an absolute path.`,
      });

      return;
    }

    try {
      const base = systemEnvironment();

      execFile(
        command,
        [...args],
        {
          timeout: options.timeoutMs,
          encoding: "utf8",
          env: { ...base, ...options.env, PATH: base.PATH },
          signal: options.signal,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          const durationMs = performance.now() - startedAt;

          if (!error) {
            resolve({ exitCode: 0, stdout, stderr, durationMs });

            return;
          }

          resolve({
            exitCode: Option.getOrNull(decodeExitCode(error.code)),
            stdout,
            stderr,
            durationMs,
            error: classify(error, stderr),
            message: error.message,
          });
        },
      );
    } catch (error) {
      resolve({
        exitCode: null,
        stdout: "",
        stderr: "",
        durationMs: performance.now() - startedAt,
        error: "failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });
};
