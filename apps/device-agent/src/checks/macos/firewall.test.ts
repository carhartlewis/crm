import { describe, expect, test } from "bun:test";
import type { ExecOutcome } from "../exec.ts";
import { macFirewall, parseMacFirewall, SOCKETFILTERFW_PATH } from "./firewall.ts";

const observedAt = "2026-12-03T12:00:00.000Z";

const outcome = (stdout: string, change: Partial<ExecOutcome> = {}): ExecOutcome => ({
  exitCode: 0,
  stdout,
  stderr: "",
  durationMs: 8,
  ...change,
});

describe("the macOS firewall check", () => {
  test("enabled, or blocking every incoming connection, passes", () => {
    expect(
      parseMacFirewall(outcome("Firewall is enabled. (State = 1)\n"), observedAt),
    ).toMatchObject({
      checkType: "firewall",
      status: "pass",
      reason: "enabled",
      evidence: { command: "socketfilterfw --getglobalstate", exitCode: 0 },
    });

    expect(parseMacFirewall(outcome("Firewall is enabled. (State = 2)"), observedAt).status).toBe(
      "pass",
    );
  });

  test("disabled is a measured fail", () => {
    expect(
      parseMacFirewall(outcome("Firewall is disabled. (State = 0)"), observedAt),
    ).toMatchObject({ status: "fail", reason: "disabled" });
  });

  test("anything else is unknown, never a fail", () => {
    expect(parseMacFirewall(outcome(""), observedAt).reason).toBe("empty_output");
    expect(parseMacFirewall(outcome("Firewall is enabled. (State = 0)"), observedAt).reason).toBe(
      "unrecognized_output",
    );
    expect(
      parseMacFirewall(outcome("", { exitCode: null, error: "timed_out" }), observedAt).reason,
    ).toBe("timed_out");
  });

  test("it runs socketfilterfw by its absolute path", async () => {
    const calls: string[] = [];

    const checked = await macFirewall.run({
      exec: async (command) => {
        calls.push(command);

        return outcome("Firewall is enabled. (State = 1)");
      },
      now: () => new Date(observedAt),
      signal: new AbortController().signal,
      platform: "macos",
      env: {},
    });

    expect(calls).toEqual([SOCKETFILTERFW_PATH]);
    expect(checked.status).toBe("pass");
    expect(macFirewall.value(checked)).toBe("On");
  });
});
