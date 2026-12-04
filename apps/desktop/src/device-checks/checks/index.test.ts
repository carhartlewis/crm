import { describe, expect, it } from "bun:test";
import type { CheckResult } from "../shared/types.ts";
import { runAllChecks } from "./index.ts";
import type { CheckDefinition } from "./types.ts";

const OBSERVED_AT = "2026-11-24T09:30:00.000Z";

function definition(
  overrides: Partial<CheckDefinition> & Pick<CheckDefinition, "run">,
): CheckDefinition {
  return {
    type: "disk_encryption",
    platforms: ["macos"],
    label: "Test check",
    command: "test command",
    timeoutMs: 1000,
    describe: () => "",
    value: () => "",
    ...overrides,
  };
}

function pass(type: CheckResult["checkType"] = "disk_encryption"): CheckResult {
  return {
    checkType: type,
    status: "pass",
    evidence: {
      command: "x",
      exitCode: 0,
      stdout: "",
      stderr: "",
      durationMs: 1,
    },
    observedAt: OBSERVED_AT,
  };
}

const now = () => new Date(OBSERVED_AT);

describe("runAllChecks", () => {
  it("records a throwing check as unknown with the error as evidence", async () => {
    const [result] = await runAllChecks({
      platform: "macos",
      expected: ["disk_encryption"],
      now,
      checks: [
        definition({
          run: async () => {
            throw new Error("boom");
          },
        }),
      ],
    });

    expect(result?.status).toBe("unknown");
    expect(result?.reason).toBe("command_failed");
    expect(result?.evidence.stderr).toContain("boom");
    expect(result?.evidence.command).toBe("test command");
  });

  it("records a result for another type as unknown", async () => {
    const [result] = await runAllChecks({
      platform: "macos",
      expected: ["disk_encryption"],
      now,
      checks: [definition({ run: async () => pass("firewall") })],
    });

    expect(result?.checkType).toBe("disk_encryption");
    expect(result?.status).toBe("unknown");
  });

  it("records a status outside the tri-state as unknown", async () => {
    const [result] = await runAllChecks({
      platform: "macos",
      expected: ["disk_encryption"],
      now,
      checks: [
        definition({
          run: async () => Object.assign(pass(), { status: "passed" }),
        }),
      ],
    });

    expect(result?.status).toBe("unknown");
  });

  it("skips a check the server does not expect", async () => {
    let ran = false;

    const results = await runAllChecks({
      platform: "macos",
      expected: ["firewall"],
      now,
      checks: [
        definition({
          run: async () => {
            ran = true;

            return pass();
          },
        }),
      ],
    });

    expect(results).toEqual([]);
    expect(ran).toBe(false);
  });

  it("records a check that runs past its budget as unknown", async () => {
    const [result] = await runAllChecks({
      platform: "macos",
      expected: ["disk_encryption"],
      now,
      checks: [
        definition({
          timeoutMs: 10,
          run: () => new Promise<CheckResult>(() => {}),
        }),
      ],
    });

    expect(result?.status).toBe("unknown");
    expect(result?.evidence.stderr).toContain("did not finish");
  });

  it("returns a passing result unchanged", async () => {
    const results = await runAllChecks({
      platform: "macos",
      expected: ["disk_encryption"],
      now,
      checks: [definition({ run: async () => pass() })],
    });

    expect(results).toEqual([pass()]);
  });
});
