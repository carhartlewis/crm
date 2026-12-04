import { describe, expect, it } from "bun:test";
import { execRunner } from "./exec.ts";

describe("execRunner", () => {
  it("returns stdout and exit code 0 for a command that succeeds", async () => {
    const outcome = await execRunner("/bin/sh", ["-c", "echo hello"], {
      timeoutMs: 5000,
    });

    expect(outcome.exitCode).toBe(0);
    expect(outcome.stdout).toBe("hello\n");
    expect(outcome.error).toBeUndefined();
  });

  it("reports a missing binary as not_found", async () => {
    const outcome = await execRunner("/usr/bin/definitely-not-a-binary", [], {
      timeoutMs: 1000,
    });

    expect(outcome.error).toBe("not_found");
    expect(outcome.exitCode).toBeNull();
  });

  it("reports a command that runs past its timeout as timed_out", async () => {
    const outcome = await execRunner("/bin/sh", ["-c", "sleep 5"], {
      timeoutMs: 50,
    });

    expect(outcome.error).toBe("timed_out");
    expect(outcome.exitCode).toBeNull();
    expect(outcome.durationMs).toBeLessThan(4000);
  });

  it("keeps a non-zero exit code", async () => {
    const outcome = await execRunner("/bin/sh", ["-c", "exit 3"], {
      timeoutMs: 1000,
    });

    expect(outcome.exitCode).toBe(3);
    expect(outcome.error).toBe("failed");
  });

  it("refuses a bare command name", async () => {
    const outcome = await execRunner("sh", ["-c", "true"], { timeoutMs: 1000 });

    expect(outcome.error).toBe("failed");
    expect(outcome.exitCode).toBeNull();
  });

  it("runs with the fixed system PATH", async () => {
    const outcome = await execRunner("/bin/sh", ["-c", 'printf %s "$PATH"'], {
      timeoutMs: 1000,
    });

    expect(outcome.stdout).toBe("/usr/bin:/bin:/usr/sbin:/sbin");
  });
});
