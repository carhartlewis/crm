import { describe, expect, it } from "bun:test";
import type { ExecOutcome, ExecRunner } from "../exec.ts";
import type { CheckContext } from "../types.ts";
import {
  ANTIVIRUS_COMMAND,
  ANTIVIRUS_TIMEOUT_MS,
  CLAMAV_UNIT,
  linuxAntivirus,
  parseClamavStatus,
  SYSTEMCTL_PATH,
} from "./antivirus.ts";

const OBSERVED_AT = "2026-11-27T09:30:00.000Z";

/** `systemctl is-active clamav-daemon`, as printed with and without the daemon. */
const ACTIVE = "active\n";

const INACTIVE = "inactive\n";

const FAILED = "failed\n";

function answered(stdout: string, exitCode: number, stderr = ""): ExecOutcome {
  return {
    stdout,
    stderr,
    exitCode,
    durationMs: 22,
    error: exitCode === 0 ? undefined : "failed",
  };
}

function contextFor(exec: ExecRunner): CheckContext {
  return {
    exec,
    now: () => new Date(OBSERVED_AT),
    signal: new AbortController().signal,
    platform: "linux",
    env: {},
  };
}

describe("parseClamavStatus", () => {
  it("reports pass when the daemon is active", () => {
    const result = parseClamavStatus(answered(ACTIVE, 0), OBSERVED_AT);

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
    expect(result.checkType).toBe("antivirus");
    expect(result.evidence).toEqual({
      command: "systemctl is-active clamav-daemon",
      exitCode: 0,
      stdout: ACTIVE,
      stderr: "",
      durationMs: 22,
    });
  });

  it("reports fail for inactive, read through the exit code systemctl answers with", () => {
    const result = parseClamavStatus(answered(INACTIVE, 3), OBSERVED_AT);

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
    expect(result.evidence.exitCode).toBe(3);
  });

  it("reports fail for a failed unit", () => {
    expect(parseClamavStatus(answered(FAILED, 3), OBSERVED_AT).status).toBe("fail");
  });

  it("reports unknown, not pass, while the unit is still starting", () => {
    const result = parseClamavStatus(answered("activating\n", 3), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("reports unknown when systemctl answers with no state", () => {
    const result = parseClamavStatus(answered("", 0), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
  });

  it("reports unknown when systemctl is not installed", () => {
    const result = parseClamavStatus(
      {
        stdout: "",
        stderr: "",
        exitCode: null,
        error: "not_found",
        durationMs: 0,
      },
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("command_failed");
    expect(result.evidence.exitCode).toBeNull();
  });

  it("reports unknown when the command times out", () => {
    const result = parseClamavStatus(
      {
        stdout: "",
        stderr: "",
        exitCode: null,
        error: "timed_out",
        durationMs: 10_000,
      },
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("timed_out");
  });
});

describe("linuxAntivirus.run", () => {
  it("runs the fixed systemctl against the ClamAV unit", async () => {
    const calls: Array<{
      command: string;
      args: readonly string[];
      timeoutMs: number;
    }> = [];

    const exec: ExecRunner = async (command, args, options) => {
      calls.push({ command, args, timeoutMs: options.timeoutMs });

      return answered(ACTIVE, 0);
    };

    const result = await linuxAntivirus.run(contextFor(exec));

    expect(calls).toEqual([
      {
        command: SYSTEMCTL_PATH,
        args: ["is-active", CLAMAV_UNIT],
        timeoutMs: ANTIVIRUS_TIMEOUT_MS,
      },
    ]);
    expect(result.status).toBe("pass");
    expect(result.evidence.command).toBe(ANTIVIRUS_COMMAND);
  });
});

describe("linuxAntivirus copy", () => {
  it("has no fix button and names the daemon state", () => {
    expect(linuxAntivirus.fix).toBeUndefined();
    expect(linuxAntivirus.value(parseClamavStatus(answered(ACTIVE, 0), OBSERVED_AT))).toBe(
      "Running",
    );
    expect(linuxAntivirus.value(parseClamavStatus(answered(INACTIVE, 3), OBSERVED_AT))).toBe(
      "Stopped",
    );
    expect(linuxAntivirus.value(parseClamavStatus(answered("", 0), OBSERVED_AT))).toBe("Unknown");
  });
});
