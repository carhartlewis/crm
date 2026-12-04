import { describe, expect, test } from "bun:test";
import type { DeviceCheckedIn } from "@comp/core/api";
import type { AgentSnapshot, CheckResult, StoredEnrolment } from "../shared/types.ts";
import { type AgentDeps, createAgent } from "./agent.ts";
import type { CheckInOutcome } from "./reporter.ts";
import type { AgentStore } from "./store.ts";

const now = new Date("2026-12-03T12:00:00.000Z");

const enrolment: StoredEnrolment = {
  deviceId: "dev_1",
  workspaceName: "Acme",
  personName: "Pat Person",
  expectedChecks: ["disk_encryption", "firewall", "os_up_to_date"],
};

const fileVaultOff: CheckResult = {
  checkType: "disk_encryption",
  status: "fail",
  reason: "disabled",
  evidence: {
    command: "fdesetup status",
    exitCode: 0,
    stdout: "FileVault is Off.",
    stderr: "",
    durationMs: 30,
  },
  observedAt: now.toISOString(),
};

const answer: DeviceCheckedIn = {
  device_id: "dev_1",
  status: "fail",
  checks: [
    { kind: "disk_encryption", status: "fail", reason: "disabled", observed_at: now.toISOString() },
    { kind: "firewall", status: "unknown", reason: "not_reported", observed_at: now.toISOString() },
    { kind: "os_up_to_date", status: "pass", reason: "enabled", observed_at: now.toISOString() },
  ],
  next_check_in_seconds: 1800,
  expected_checks: ["disk_encryption", "firewall", "os_up_to_date"],
  token: "da1_rotated",
};

function memoryStore(initial: Stored) {
  const state = { enrolment: initial.enrolment, token: initial.token };

  const store: AgentStore = {
    load: async () => ({ ...state }),
    save: async (next, token) => {
      state.enrolment = next;
      state.token = token;
    },
    saveToken: async (token) => {
      state.token = token;
    },
    saveEnrolment: async (next) => {
      state.enrolment = next;
    },
    clear: async () => {
      state.enrolment = null;
      state.token = null;
    },
  };

  return { store, state };
}

interface Stored {
  readonly enrolment: StoredEnrolment | null;
  readonly token: string | null;
}

function agent(outcome: CheckInOutcome, stored: Stored = { enrolment, token: "da1_token" }) {
  const memory = memoryStore(stored);
  const sent: { token: string; kinds: string[] }[] = [];
  const snapshots: AgentSnapshot[] = [];

  const deps: AgentDeps = {
    store: memory.store,
    platform: "macos",
    agentVersion: "0.1.0",
    deviceName: "Work MacBook",
    runChecks: async () => [fileVaultOff],
    osVersion: async () => "26.1",
    send: async (token, body) => {
      sent.push({ token, kinds: body.checks.map((check) => check.kind) });

      return outcome;
    },
    enrol: async () => ({ status: "enrolled", enrolment, token: "da1_new" }),
    now: () => now,
    onChange: (snapshot) => snapshots.push(snapshot),
  };

  return { agent: createAgent(deps), memory, sent, snapshots };
}

describe("the agent", () => {
  test("a check-in sends the results, shows the API's verdict and keeps a rotated token", async () => {
    const { agent: subject, memory, sent } = agent({ kind: "delivered", answer });

    expect(await subject.load()).toBe(true);
    expect(await subject.cycle("run-1")).toEqual({ next: "after", seconds: 1800 });
    expect(sent).toEqual([{ token: "da1_token", kinds: ["disk_encryption"] }]);
    expect(memory.state.token).toBe("da1_rotated");

    const snapshot = subject.snapshot();

    expect(snapshot.status).toBe("fail");
    expect(
      snapshot.checks.map((check) => [check.type, check.status, check.fix?.label ?? null]),
    ).toEqual([
      ["disk_encryption", "fail", "Open FileVault settings"],
      ["firewall", "unknown", null],
      ["os_up_to_date", "pass", null],
    ]);
  });

  test("a 401 signs the device out and stops the schedule", async () => {
    const { agent: subject, memory } = agent({ kind: "unauthorized" });

    await subject.load();

    expect(await subject.cycle("run-1")).toEqual({ next: "stop" });
    expect(memory.state).toEqual({ enrolment: null, token: null });
    expect(subject.snapshot()).toMatchObject({ screen: "sign_in", status: "signed_out" });
  });

  test("a network failure asks for a retry", async () => {
    const { agent: subject } = agent({ kind: "retry", httpStatus: null, message: "offline" });

    await subject.load();

    expect(await subject.cycle("run-1")).toEqual({ next: "retry" });
    expect(subject.snapshot().checkIn).toEqual({
      attemptedAt: now.toISOString(),
      delivered: false,
      message: "offline",
    });
  });

  test("signed out, nothing is sent; signing in keeps the enrolment", async () => {
    const {
      agent: subject,
      memory,
      sent,
    } = agent({ kind: "delivered", answer }, { enrolment: null, token: null });

    expect(await subject.load()).toBe(false);
    expect(await subject.cycle("run-1")).toEqual({ next: "stop" });
    expect(sent).toEqual([]);

    expect(await subject.signIn()).toBe(true);
    expect(memory.state).toEqual({ enrolment, token: "da1_new" });
    expect(subject.snapshot()).toMatchObject({ screen: "status", workspaceName: "Acme" });
  });
});
