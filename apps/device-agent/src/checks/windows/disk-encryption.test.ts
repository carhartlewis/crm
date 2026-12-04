import { describe, expect, it } from "bun:test";
import type { ExecOutcome, ExecRunner } from "../exec.ts";
import type { CheckContext } from "../types.ts";
import {
  BITLOCKER_COMMAND,
  BITLOCKER_TIMEOUT_MS,
  parseBitLockerStatus,
  windowsDiskEncryption,
} from "./disk-encryption.ts";
import { powershellPath } from "./powershell.ts";

const OBSERVED_AT = "2026-11-27T09:30:00.000Z";

/** What PowerShell 5.1 prints for a system volume BitLocker protects. */
const PROTECTED = "On\r\n";

/** The numeric form of the same `ProtectionStatus` value. */
const PROTECTED_NUMERIC = "1\r\n";

const UNPROTECTED = "Off\r\n";

function succeeded(stdout: string, stderr = ""): ExecOutcome {
  return { stdout, stderr, exitCode: 0, durationMs: 240 };
}

function failed(
  stderr: string,
  error: NonNullable<ExecOutcome["error"]>,
  exitCode: number | null = 1,
): ExecOutcome {
  return { stdout: "", stderr, exitCode, error, durationMs: 180 };
}

function contextFor(exec: ExecRunner): CheckContext {
  return {
    exec,
    now: () => new Date(OBSERVED_AT),
    signal: new AbortController().signal,
    platform: "windows",
    env: {},
  };
}

describe("parseBitLockerStatus", () => {
  it("reports pass when the system volume is protected", () => {
    const result = parseBitLockerStatus(succeeded(PROTECTED), OBSERVED_AT);

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
    expect(result.checkType).toBe("disk_encryption");
    expect(result.observedAt).toBe(OBSERVED_AT);
    expect(result.evidence).toEqual({
      command: "powershell Get-BitLockerVolume -MountPoint $env:SystemDrive",
      exitCode: 0,
      stdout: PROTECTED,
      stderr: "",
      durationMs: 240,
    });
  });

  it("reads the numeric form of the enum too", () => {
    expect(parseBitLockerStatus(succeeded(PROTECTED_NUMERIC), OBSERVED_AT).status).toBe("pass");
  });

  it("reports fail when protection is off", () => {
    const result = parseBitLockerStatus(succeeded(UNPROTECTED), OBSERVED_AT);

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reads a zero as off", () => {
    expect(parseBitLockerStatus(succeeded("0\r\n"), OBSERVED_AT).status).toBe("fail");
  });

  it("reports unknown, not fail, for the enum's third state", () => {
    const result = parseBitLockerStatus(succeeded("Unknown\r\n"), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("reports unknown for a suspended volume", () => {
    const result = parseBitLockerStatus(succeeded("Suspended\r\n"), OBSERVED_AT);

    expect(result.status).toBe("unknown");
  });

  it("reports unknown when the cmdlet prints nothing", () => {
    const result = parseBitLockerStatus(succeeded(" \r\n"), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
  });

  it("reports unknown when the BitLocker cmdlets are not on this edition", () => {
    const result = parseBitLockerStatus(
      failed("Get-BitLockerVolume : The term 'Get-BitLockerVolume' is not recognized", "failed"),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
    expect(result.evidence.exitCode).toBe(1);
  });

  it("reports unknown with the matching reason when PowerShell is denied", () => {
    const result = parseBitLockerStatus(failed("Access is denied.", "failed"), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
  });

  it("reports unknown when the command never started", () => {
    const result = parseBitLockerStatus(failed("", "not_found", null), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("command_failed");
    expect(result.evidence.exitCode).toBeNull();
  });

  it("reports unknown when the command times out", () => {
    const result = parseBitLockerStatus(failed("", "timed_out", null), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("timed_out");
  });
});

describe("windowsDiskEncryption.run", () => {
  it("runs the 64-bit PowerShell with the fixed flags and one script", async () => {
    const calls: Array<{
      command: string;
      args: readonly string[];
      timeoutMs: number;
    }> = [];

    const exec: ExecRunner = async (command, args, options) => {
      calls.push({ command, args, timeoutMs: options.timeoutMs });

      return succeeded(PROTECTED);
    };

    const result = await windowsDiskEncryption.run(contextFor(exec));

    expect(calls).toEqual([
      {
        command: powershellPath(),
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Get-BitLockerVolume -MountPoint $env:SystemDrive | Select-Object -ExpandProperty ProtectionStatus",
        ],
        timeoutMs: BITLOCKER_TIMEOUT_MS,
      },
    ]);
    expect(result.status).toBe("pass");
    expect(result.evidence.command).toBe(BITLOCKER_COMMAND);
  });
});

describe("windowsDiskEncryption copy", () => {
  it("offers Windows Settings for the fix", () => {
    expect(windowsDiskEncryption.fix?.settingsUrls).toEqual(["ms-settings:deviceencryption"]);
  });

  it("shows On, Off and Unknown in the window's column", () => {
    expect(columnValue(PROTECTED)).toBe("On");
    expect(columnValue(UNPROTECTED)).toBe("Off");
    expect(columnValue("")).toBe("Unknown");
  });
});

/** The window's right-hand column for one reading. */
function columnValue(stdout: string) {
  return windowsDiskEncryption.value(parseBitLockerStatus(succeeded(stdout), OBSERVED_AT));
}
