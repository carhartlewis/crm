import { describe, expect, test } from "bun:test";
import type { DeviceCheckedIn, DeviceCheckIn } from "@comp/core/api";
import type { CheckResult } from "./shared/types.ts";
import { sendCheckIn, toCheckIn } from "./reporter.ts";

const observedAt = "2026-12-03T12:00:00.000Z";

const result = (checkType: CheckResult["checkType"], stdout: string): CheckResult => ({
  checkType,
  status: "pass",
  reason: "enabled",
  evidence: { command: "probe", exitCode: 0, stdout, stderr: "", durationMs: 9 },
  observedAt,
});

const runId = "0b6f2c1e-7f43-4d8b-9a3e-2f1b6c0d9e8a";

describe("the check-in body", () => {
  test("names each field the API reads, once per check, and never os_up_to_date", () => {
    const body = toCheckIn({
      runId,
      agentVersion: "0.1.0",
      osVersion: " 26.1 ",
      results: [
        result("disk_encryption", "FileVault is On."),
        result("disk_encryption", "again"),
        result("os_up_to_date", "26.1"),
      ],
    });

    expect(body).toEqual({
      run_id: runId,
      agent_version: "0.1.0",
      os_version: "26.1",
      checks: [
        {
          kind: "disk_encryption",
          status: "pass",
          reason: "enabled",
          observed_at: observedAt,
          evidence: {
            command: "probe",
            exit_code: 0,
            stdout: "FileVault is On.",
            stderr: "",
            duration_ms: 9,
          },
        },
      ],
    });
  });

  test("drops NUL bytes Postgres cannot store", () => {
    const body = toCheckIn({
      runId,
      agentVersion: "0.1.0",
      osVersion: undefined,
      results: [result("firewall", "on\0")],
    });

    expect(body.checks[0]?.evidence.stdout).toBe("on");
    expect("os_version" in body).toBe(false);
  });
});

const body: DeviceCheckIn = { run_id: runId, agent_version: "0.1.0", checks: [] };

/** An API that answers every request with one status and JSON text. */
const answering = (status: number, text: string) => {
  const calls: { url: string; init: RequestInit }[] = [];

  return {
    calls,
    fetch: async (url: string, init: RequestInit) => {
      calls.push({ url, init });

      return new Response(text, { status });
    },
  };
};

const send = (status: number, text = "{}") =>
  sendCheckIn({ fetch: answering(status, text).fetch, apiUrl: "https://api.example" }, "t", body);

describe("sending a check-in", () => {
  test("posts with the bearer token and reads the API's answer", async () => {
    const answer: DeviceCheckedIn = {
      device_id: "dev_1",
      status: "pass",
      checks: [],
      next_check_in_seconds: 3600,
      expected_checks: ["disk_encryption"],
    };

    const api = answering(200, JSON.stringify(answer));

    const outcome = await sendCheckIn(
      { fetch: api.fetch, apiUrl: "https://api.example" },
      "da1_t",
      body,
    );

    expect(outcome).toEqual({ kind: "delivered", answer });
    expect(api.calls[0]?.url).toBe("https://api.example/api/device-agent/check-ins");
    expect(new Headers(api.calls[0]?.init.headers).get("authorization")).toBe("Bearer da1_t");
  });

  test("401 ends the enrolment; 5xx and an unreadable answer retry; 400 does not", async () => {
    expect((await send(401)).kind).toBe("unauthorized");
    expect((await send(503)).kind).toBe("retry");
    expect((await send(200, JSON.stringify({ nope: true }))).kind).toBe("retry");
    expect((await send(400)).kind).toBe("rejected");
  });

  test("a network failure retries", async () => {
    const outcome = await sendCheckIn(
      {
        fetch: async () => {
          throw new Error("offline");
        },
        apiUrl: "https://api.example",
      },
      "t",
      body,
    );

    expect(outcome).toEqual({ kind: "retry", httpStatus: null, message: "offline" });
  });

  test("a sign-out aborts a check-in on the wire", async () => {
    const cancel = new AbortController();
    const api = answering(200, "{}");

    cancel.abort();
    await sendCheckIn(
      { fetch: api.fetch, apiUrl: "https://api.example" },
      "da1_t",
      body,
      cancel.signal,
    );

    expect(api.calls[0]?.init.signal?.aborted).toBe(true);
  });
});
