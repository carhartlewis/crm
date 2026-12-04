import { describe, expect, it } from "bun:test";
import type { ExecOutcome, ExecRunner } from "../exec.ts";
import type { CheckContext } from "../types.ts";
import {
  FIREWALL_COMMAND,
  FIREWALL_TIMEOUT_MS,
  parseFirewallProfiles,
  windowsFirewall,
} from "./firewall.ts";

const OBSERVED_AT = "2026-11-27T09:30:00.000Z";

/**
 * What `Get-NetFirewallProfile -PolicyStore ActiveStore | Select-Object Name,Enabled |
 * ConvertTo-Json` prints on Windows 11.
 */
const EVERY_PROFILE_ON = `[
    {
        "Name":  "Domain",
        "Enabled":  true
    },
    {
        "Name":  "Private",
        "Enabled":  true
    },
    {
        "Name":  "Public",
        "Enabled":  true
    }
]`;

const PUBLIC_PROFILE_OFF = `[
    {
        "Name":  "Domain",
        "Enabled":  true
    },
    {
        "Name":  "Private",
        "Enabled":  true
    },
    {
        "Name":  "Public",
        "Enabled":  false
    }
]`;

/** A machine with one profile prints one object rather than an array. */
const ONE_PROFILE_ON = `{
    "Name":  "Domain",
    "Enabled":  true
}`;

function succeeded(stdout: string, stderr = ""): ExecOutcome {
  return { stdout, stderr, exitCode: 0, durationMs: 290 };
}

function failed(
  stderr: string,
  error: NonNullable<ExecOutcome["error"]>,
  exitCode: number | null = 1,
): ExecOutcome {
  return { stdout: "", stderr, exitCode, error, durationMs: 240 };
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

describe("parseFirewallProfiles", () => {
  it("reports pass when every profile is on", () => {
    const result = parseFirewallProfiles(succeeded(EVERY_PROFILE_ON), OBSERVED_AT);

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
    expect(result.checkType).toBe("firewall");
    expect(result.observedAt).toBe(OBSERVED_AT);
    expect(result.evidence.command).toBe(
      "powershell Get-NetFirewallProfile -PolicyStore ActiveStore",
    );
  });

  it("reads a single profile object", () => {
    expect(parseFirewallProfiles(succeeded(ONE_PROFILE_ON), OBSERVED_AT).status).toBe("pass");
  });

  it("reports fail when any profile is off", () => {
    const result = parseFirewallProfiles(succeeded(PUBLIC_PROFILE_OFF), OBSERVED_AT);

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reports unknown, not pass, when no profile came back", () => {
    const result = parseFirewallProfiles(succeeded("[]"), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
  });

  it("reports unknown for an output that is not the list", () => {
    const result = parseFirewallProfiles(succeeded("Get-NetFirewallProfile failed."), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("reports unknown for an object without Enabled", () => {
    const result = parseFirewallProfiles(succeeded('{"Name":  "Domain"}'), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("reports unknown when the command never started", () => {
    const result = parseFirewallProfiles(failed("", "not_found", null), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("command_failed");
    expect(result.evidence.exitCode).toBeNull();
  });

  it("reports unknown with the matching reason when denied", () => {
    const result = parseFirewallProfiles(failed("Access is denied.", "failed"), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
  });
});

describe("windowsFirewall.run", () => {
  it("casts Enabled to a boolean in the Select, so the evidence is not 0/1", async () => {
    const calls: Array<{ args: readonly string[] }> = [];

    const exec: ExecRunner = async (command, args) => {
      calls.push({ args });

      return succeeded(EVERY_PROFILE_ON);
    };

    const result = await windowsFirewall.run(contextFor(exec));

    expect(calls).toEqual([
      {
        args: [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Get-NetFirewallProfile -PolicyStore ActiveStore | Select-Object Name,@{Name='Enabled';Expression={[bool]$_.Enabled}} | ConvertTo-Json",
        ],
      },
    ]);
    expect(result.status).toBe("pass");
  });

  it("gives the read its own time budget", async () => {
    const timeouts: number[] = [];

    const exec: ExecRunner = async (command, args, options) => {
      timeouts.push(options.timeoutMs);

      return succeeded(EVERY_PROFILE_ON);
    };

    await windowsFirewall.run(contextFor(exec));

    expect(timeouts).toEqual([FIREWALL_TIMEOUT_MS]);
  });
});

describe("windowsFirewall copy", () => {
  it("opens Windows Security for the fix and names its command", () => {
    expect(windowsFirewall.fix?.settingsUrls).toEqual(["ms-settings:windowsdefender"]);
    expect(windowsFirewall.command).toBe(FIREWALL_COMMAND);
  });

  it("shows On, Off and Unknown in the window's column", () => {
    expect(columnValue(EVERY_PROFILE_ON)).toBe("On");
    expect(columnValue(PUBLIC_PROFILE_OFF)).toBe("Off");
    expect(columnValue("")).toBe("Unknown");
  });
});

/** The window's right-hand column for one reading. */
function columnValue(stdout: string) {
  return windowsFirewall.value(parseFirewallProfiles(succeeded(stdout), OBSERVED_AT));
}
