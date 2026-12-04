import { describe, expect, it } from "bun:test";
import type { ExecOutcome, ExecRunner } from "../exec.ts";
import {
  FDESETUP_PATH,
  FILEVAULT_TIMEOUT_MS,
  macDiskEncryption,
  parseFileVaultStatus,
} from "./disk-encryption.ts";

const OBSERVED_AT = "2026-11-24T09:30:00.000Z";

function succeeded(stdout: string, stderr = ""): ExecOutcome {
  return { stdout, stderr, exitCode: 0, durationMs: 18 };
}

function failed(
  stderr: string,
  error: NonNullable<ExecOutcome["error"]>,
  exitCode: number | null = 1,
): ExecOutcome {
  return { stdout: "", stderr, exitCode, error, durationMs: 22 };
}

describe("parseFileVaultStatus", () => {
  it("reports pass when FileVault is on", () => {
    const result = parseFileVaultStatus(succeeded("FileVault is On.\n"), OBSERVED_AT);

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
    expect(result.checkType).toBe("disk_encryption");
    expect(result.observedAt).toBe(OBSERVED_AT);
    expect(result.evidence).toEqual({
      command: "fdesetup status",
      exitCode: 0,
      stdout: "FileVault is On.\n",
      stderr: "",
      durationMs: 18,
    });
  });

  it("accepts the sentence without its period and in any case", () => {
    expect(parseFileVaultStatus(succeeded("filevault is on"), OBSERVED_AT).status).toBe("pass");
    expect(parseFileVaultStatus(succeeded("  FileVault is On.  \n"), OBSERVED_AT).status).toBe(
      "pass",
    );
  });

  it("reports fail when FileVault is off", () => {
    const result = parseFileVaultStatus(succeeded("FileVault is Off.\n"), OBSERVED_AT);

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reports unknown when the output is empty", () => {
    const result = parseFileVaultStatus(succeeded("   \n"), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
  });

  it("reports unknown when the output is not the sentence", () => {
    const result = parseFileVaultStatus(
      succeeded("FileVault is On. Deferred enablement pending."),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("passes when encryption is still in progress on a following line", () => {
    const result = parseFileVaultStatus(
      succeeded("FileVault is On.\nEncryption in progress: Percent completed = 42"),
      OBSERVED_AT,
    );

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
  });

  it("reports unknown, not fail, when FileVault turns on at the next login", () => {
    const result = parseFileVaultStatus(
      succeeded("FileVault is Off.\nDeferred enablement appears to be active for user 'alice'."),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("reports unknown when the output names both states", () => {
    const result = parseFileVaultStatus(
      succeeded("FileVault is On.\nFileVault is Off."),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("reports unknown when the command is denied", () => {
    const result = parseFileVaultStatus(
      failed("fdesetup: not authorized to read FileVault status", "permission_denied"),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
    expect(result.evidence.exitCode).toBe(1);
    expect(result.evidence.stderr).toContain("not authorized");
  });

  it("reports unknown when the command fails for another reason", () => {
    const result = parseFileVaultStatus(failed("fdesetup: something broke", "failed"), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("command_failed");
    expect(result.evidence.exitCode).toBe(1);
  });

  it("reports unknown when the command times out", () => {
    const result = parseFileVaultStatus(failed("", "timed_out", null), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("timed_out");
    expect(result.evidence.exitCode).toBeNull();
  });

  it("never reports a failure from output alone unless FileVault is explicitly off", () => {
    for (const stdout of ["", "FileVault is On.", "FileVault status unavailable", "On"]) {
      expect(parseFileVaultStatus(succeeded(stdout), OBSERVED_AT).status).not.toBe("fail");
    }
  });

  it("truncates stdout to 2000 characters and stderr to 1000", () => {
    const result = parseFileVaultStatus(
      {
        stdout: "x".repeat(5000),
        stderr: "y".repeat(3000),
        exitCode: 0,
        durationMs: 5,
      },
      OBSERVED_AT,
    );

    expect(result.evidence.stdout).toHaveLength(2000);
    expect(result.evidence.stderr).toHaveLength(1000);
  });
});

describe("macDiskEncryption.run", () => {
  it("runs /usr/bin/fdesetup status with a ten second timeout and the current time", async () => {
    const calls: Array<{
      command: string;
      args: readonly string[];
      timeoutMs: number;
    }> = [];

    const exec: ExecRunner = async (command, args, options) => {
      calls.push({ command, args, timeoutMs: options.timeoutMs });

      return succeeded("FileVault is On.\n");
    };

    const result = await macDiskEncryption.run({
      exec,
      now: () => new Date(OBSERVED_AT),
      signal: new AbortController().signal,
      platform: "macos",
      env: {},
    });

    expect(calls).toEqual([
      {
        command: FDESETUP_PATH,
        args: ["status"],
        timeoutMs: FILEVAULT_TIMEOUT_MS,
      },
    ]);
    expect(result.status).toBe("pass");
    expect(result.evidence.command).toBe("fdesetup status");
    expect(result.observedAt).toBe(OBSERVED_AT);
  });

  it("turns a missing fdesetup into unknown, never pass", async () => {
    const result = await macDiskEncryption.run({
      exec: async () => failed("", "not_found", null),
      now: () => new Date(OBSERVED_AT),
      signal: new AbortController().signal,
      platform: "macos",
      env: {},
    });

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("command_failed");
    expect(result.evidence.exitCode).toBeNull();
  });
});

describe("macDiskEncryption.describe", () => {
  it("never tells the user to grant Full Disk Access", () => {
    const sentence = macDiskEncryption.describe(
      parseFileVaultStatus(failed("not authorized", "permission_denied"), OBSERVED_AT),
    );

    expect(sentence).not.toContain("Full Disk Access");
    expect(sentence).toContain("Restart the agent or contact your admin");
  });
});
