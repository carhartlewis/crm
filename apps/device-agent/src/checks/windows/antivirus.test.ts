import { describe, expect, it } from "bun:test";
import type { ExecOutcome, ExecRunner } from "../exec.ts";
import type { CheckContext } from "../types.ts";
import {
  ANTIVIRUS_COMMAND,
  ANTIVIRUS_TIMEOUT_MS,
  MAX_SIGNATURE_AGE_DAYS,
  parseAntivirusStatus,
  windowsAntivirus,
} from "./antivirus.ts";
import { powershellPath } from "./powershell.ts";

const OBSERVED_AT = "2026-11-27T09:30:00.000Z";

/**
 * What `Get-MpComputerStatus | Select-Object … | ConvertTo-Json` prints on a healthy Windows 11
 * machine. PowerShell 5.1 puts two spaces after each colon and keeps `Select-Object`'s order.
 */
const PROTECTED = `{
    "RealTimeProtectionEnabled":  true,
    "AntivirusSignatureAge":  1
}`;

const STALE_DEFINITIONS = `{
    "RealTimeProtectionEnabled":  true,
    "AntivirusSignatureAge":  12
}`;

const REAL_TIME_OFF = `{
    "RealTimeProtectionEnabled":  false,
    "AntivirusSignatureAge":  2
}`;

/** Defender was disabled by policy, so the cmdlet answers with an empty property. */
const AGE_MISSING = `{
    "RealTimeProtectionEnabled":  true,
    "AntivirusSignatureAge":  null
}`;

function succeeded(stdout: string, stderr = ""): ExecOutcome {
  return { stdout, stderr, exitCode: 0, durationMs: 310 };
}

function failed(
  stderr: string,
  error: NonNullable<ExecOutcome["error"]>,
  exitCode: number | null = 1,
): ExecOutcome {
  return { stdout: "", stderr, exitCode, error, durationMs: 260 };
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

describe("parseAntivirusStatus", () => {
  it("reports pass when real-time protection is on with current definitions", () => {
    const result = parseAntivirusStatus(succeeded(PROTECTED), OBSERVED_AT);

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
    expect(result.checkType).toBe("antivirus");
    expect(result.evidence).toEqual({
      command: "powershell Get-MpComputerStatus",
      exitCode: 0,
      stdout: PROTECTED,
      stderr: "",
      durationMs: 310,
    });
  });

  it("accepts definitions exactly one week old", () => {
    const atTheLimit = `{
    "RealTimeProtectionEnabled":  true,
    "AntivirusSignatureAge":  ${MAX_SIGNATURE_AGE_DAYS}
}`;

    expect(parseAntivirusStatus(succeeded(atTheLimit), OBSERVED_AT).status).toBe("pass");
  });

  it("reports fail when real-time protection is off", () => {
    const result = parseAntivirusStatus(succeeded(REAL_TIME_OFF), OBSERVED_AT);

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reports fail when the definitions are older than a week", () => {
    const result = parseAntivirusStatus(succeeded(STALE_DEFINITIONS), OBSERVED_AT);

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reports unknown, not pass, when the definition age cannot be read", () => {
    const result = parseAntivirusStatus(succeeded(AGE_MISSING), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
  });

  it("reports unknown for an output that is not the object", () => {
    const result = parseAntivirusStatus(
      succeeded("Get-MpComputerStatus: No status available."),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("reports unknown for an object without the two keys", () => {
    const result = parseAntivirusStatus(succeeded('{"AMServiceEnabled":  true}'), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("reports unknown when Defender is not the antivirus on this machine", () => {
    const result = parseAntivirusStatus(
      failed("Get-MpComputerStatus : The term 'Get-MpComputerStatus' is not recognized", "failed"),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
    expect(result.evidence.exitCode).toBe(1);
  });

  it("reports unknown with the matching reason when PowerShell is denied", () => {
    const result = parseAntivirusStatus(failed("Access is denied.", "failed"), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
  });

  it("reports unknown when the command timed out", () => {
    const result = parseAntivirusStatus(failed("", "timed_out", null), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("timed_out");
    expect(result.evidence.exitCode).toBeNull();
  });
});

describe("windowsAntivirus.run", () => {
  it("runs the status read through PowerShell with the fixed flags", async () => {
    const calls: Array<{
      command: string;
      args: readonly string[];
      timeoutMs: number;
    }> = [];

    const exec: ExecRunner = async (command, args, options) => {
      calls.push({ command, args, timeoutMs: options.timeoutMs });

      return succeeded(PROTECTED);
    };

    const result = await windowsAntivirus.run(contextFor(exec));

    expect(calls).toEqual([
      {
        command: powershellPath(),
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Get-MpComputerStatus | Select-Object RealTimeProtectionEnabled,AntivirusSignatureAge | ConvertTo-Json",
        ],
        timeoutMs: ANTIVIRUS_TIMEOUT_MS,
      },
    ]);
    expect(result.status).toBe("pass");
    expect(result.evidence.command).toBe(ANTIVIRUS_COMMAND);
  });
});

describe("windowsAntivirus copy", () => {
  it("opens Windows Security for the fix", () => {
    expect(windowsAntivirus.fix?.settingsUrls).toEqual(["ms-settings:windowsdefender"]);
  });

  it("shows On, Off and Unknown in the window's column", () => {
    expect(columnValue(PROTECTED)).toBe("On");
    expect(columnValue(REAL_TIME_OFF)).toBe("Off");
    expect(columnValue("")).toBe("Unknown");
  });
});

/** The window's right-hand column for one reading. */
function columnValue(stdout: string) {
  return windowsAntivirus.value(parseAntivirusStatus(succeeded(stdout), OBSERVED_AT));
}
