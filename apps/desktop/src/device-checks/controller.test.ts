import { describe, expect, test } from "bun:test";
import type { DeviceCheckedIn, EnrolDevice } from "@comp/core/api";
import type { DeviceChecksState } from "@comp/core/desktop";
import {
  createDeviceChecks,
  NO_HARDWARE_ID_MESSAGE,
  NO_KEYSTORE_MESSAGE,
  TOKEN_NOT_KEPT_MESSAGE,
} from "./controller.ts";
import type { DeviceFacts, RedeemOutcome } from "./enrolment.ts";
import { challengeOf } from "./pkce.ts";
import type { CheckInOutcome } from "./reporter.ts";
import type { Timers } from "./scheduler.ts";
import type { CheckResult, DeviceAccount, StoredDevice } from "./shared/types.ts";
import { createDeviceTokenStore, type SecretBox, type StoreFiles } from "./store.ts";

const pat: DeviceAccount = { userId: "usr_pat", workspaceId: "ws_acme" };
const patElsewhere: DeviceAccount = { userId: "usr_pat", workspaceId: "ws_other" };

const facts: DeviceFacts = {
  name: "Work MacBook",
  hostname: "work-macbook.local",
  platform: "macos",
  osVersion: "26.1",
  hardwareUuid: "6F1E2D3C-4B5A-4978-8695-A4B3C2D1E0F9",
};

const fileVaultOn: CheckResult = {
  checkType: "disk_encryption",
  status: "pass",
  reason: "enabled",
  evidence: {
    command: "fdesetup status",
    exitCode: 0,
    stdout: "FileVault is On.",
    stderr: "",
    durationMs: 30,
  },
  observedAt: "2026-12-03T12:00:00.000Z",
};

function answer(token?: string): DeviceCheckedIn {
  const checkedIn: DeviceCheckedIn = {
    device_id: "dev_1",
    status: "pass",
    checks: [],
    next_check_in_seconds: 3600,
    expected_checks: ["disk_encryption", "firewall", "os_up_to_date"],
  };

  if (!token) return checkedIn;

  return { ...checkedIn, token };
}

/** Lets the promises the controller started settle: a few turns of the event loop. */
const settle = (turns = 20): Promise<void> =>
  turns === 0
    ? Promise.resolve()
    : new Promise((resolve) => setImmediate(resolve)).then(() => settle(turns - 1));

/** Timers that run only when the test fires them. */
function manualTimers() {
  const pending = new Map<number, { run: () => void; ms: number }>();
  let next = 0;

  const timers: Timers = {
    set: (run, ms) => {
      next += 1;

      const id = next;

      pending.set(id, { run, ms });

      return () => pending.delete(id);
    },
  };

  return {
    timers,
    waits: () => [...pending.values()].map((entry) => entry.ms),
    /** Runs the first waiting timer, then lets its work settle. */
    fire: async () => {
      const [id, entry] = [...pending.entries()][0] ?? [];

      if (id === undefined || !entry) throw new Error("No timer is waiting.");

      pending.delete(id);
      entry.run();
      await settle();
    },
  };
}

function memoryKeystore(keystore = true, failWrites = false) {
  const data = new Map<string, Buffer>();

  const files: StoreFiles = {
    read: async (path) => data.get(path) ?? null,
    write: async (path, value) => {
      if (failWrites) throw new Error("The disk is full.");

      data.set(path, Buffer.from(value));
    },
    remove: async (path) => {
      data.delete(path);
    },
  };

  const box: SecretBox = {
    isAsyncEncryptionAvailable: async () => keystore,
    encryptStringAsync: async (text) => Buffer.from([...text].toReversed().join("")),
    decryptStringAsync: async (bytes) => ({
      shouldReEncrypt: false,
      result: [...bytes.toString()].toReversed().join(""),
    }),
    getSelectedStorageBackend: () => "gnome_libsecret",
  };

  return createDeviceTokenStore("/data", box, { files });
}

/** A promise the test resolves by hand, to hold the controller inside an await. */
function gate<T>() {
  const { promise, resolve } = Promise.withResolvers<T>();

  return { promise, open: resolve };
}

function harness(
  options: {
    checkIns?: CheckInOutcome[];
    redeem?: RedeemOutcome[];
    runChecks?: () => Promise<readonly CheckResult[]>;
    deviceFacts?: () => Promise<DeviceFacts | null>;
    redeemGate?: Promise<void>;
    now?: () => number;
    keystore?: boolean;
    failWrites?: boolean;
    onCaptureJobs?: Parameters<typeof createDeviceChecks>[0]["onCaptureJobs"];
  } = {},
) {
  const store = memoryKeystore(options.keystore, options.failWrites);
  const reports: DeviceChecksState[] = [];
  const clock = manualTimers();
  const challenges: string[] = [];
  const redeemed: (typeof EnrolDevice.Type)[] = [];
  const sent: { token: string; kinds: string[] }[] = [];
  const checkIns = options.checkIns ?? [];
  const redeems = options.redeem ?? [];
  let tokens = 0;
  let runs = 0;

  const checks = createDeviceChecks({
    store,
    appVersion: "0.4.0",
    deviceFacts: options.deviceFacts ?? (async () => facts),
    requestCode: (challenge) => {
      challenges.push(challenge);

      return true;
    },
    redeem: async (body) => {
      redeemed.push(body);
      tokens += 1;
      await options.redeemGate;

      return (
        redeems.shift() ?? {
          status: "enrolled",
          workspaceId: pat.workspaceId,
          device: {
            deviceId: "dev_1",
            token: `da1_token${tokens}`,
            expectedChecks: ["disk_encryption", "os_up_to_date"],
          },
        }
      );
    },
    runChecks: options.runChecks ?? (async () => [fileVaultOn]),
    osVersion: async () => "26.1",
    send: async (token, body) => {
      sent.push({ token, kinds: body.checks.map((check) => check.kind) });

      return checkIns.shift() ?? { kind: "delivered", answer: answer() };
    },
    newRunId: () => {
      runs += 1;

      return `00000000-0000-4000-8000-${String(runs).padStart(12, "0")}`;
    },
    timers: clock.timers,
    now: options.now ?? (() => 0),
    firstCheckDelayMs: 15_000,
    log: () => undefined,
    report: (state) => reports.push(state),
    onCaptureJobs: options.onCaptureJobs,
  });

  /** The window's part: a code for the newest challenge, handed back. */
  const answerNewest = async (code = "de1_onetimecode1234567") => {
    const challenge = challenges.at(-1);

    if (!challenge) throw new Error("Main asked for no code.");

    return checks.enrol(challenge, code);
  };

  return { checks, store, clock, challenges, redeemed, sent, answerNewest, reports };
}

const stored: StoredDevice = {
  deviceId: "dev_1",
  token: "da1_stored",
  expectedChecks: ["disk_encryption"],
};

describe("device checks in the desktop app", () => {
  test("a signed-in member with no token enrols; the verifier never reaches the window", async () => {
    const subject = harness();

    await subject.checks.setAccount(pat);

    expect(subject.challenges).toHaveLength(1);
    expect(await subject.answerNewest()).toBe(true);

    const [body] = subject.redeemed;
    const challenge = subject.challenges[0] ?? "";

    // Main sent the challenge only, and redeemed with the verifier that hashes to it.
    expect(body?.code).toBe("de1_onetimecode1234567");
    expect(await challengeOf(body?.code_verifier ?? "")).toBe(challenge);
    expect(subject.challenges).not.toContain(body?.code_verifier);
    expect(body?.device).toEqual({
      device_key: facts.hardwareUuid,
      name: "Work MacBook",
      hostname: "work-macbook.local",
      platform: "macos",
      os_version: "26.1",
      hardware_model: undefined,
      serial_number: undefined,
      agent_version: "0.4.0",
    });

    // The token is kept for this member and workspace only, and the first check runs at once.
    expect(await subject.store.load(pat)).toMatchObject({ token: "da1_token1" });
    expect(await subject.store.load(patElsewhere)).toBeNull();
    expect(subject.clock.waits()).toEqual([0]);

    await subject.clock.fire();

    expect(subject.sent).toEqual([{ token: "da1_token1", kinds: ["disk_encryption"] }]);
  });

  test("a code is used once, and only for main's newest challenge", async () => {
    const subject = harness();

    await subject.checks.setAccount(pat);

    expect(await subject.checks.enrol("x".repeat(43), "de1_onetimecode1234567")).toBe(false);
    expect(await subject.answerNewest()).toBe(true);
    expect(await subject.answerNewest()).toBe(false);
    expect(subject.redeemed).toHaveLength(1);
  });

  test("a stored token checks in shortly after sign-in, then on the API's interval", async () => {
    const subject = harness();

    await subject.store.save(pat, stored);
    await subject.checks.setAccount(pat);

    expect(subject.challenges).toEqual([]);
    expect(subject.clock.waits()).toEqual([15_000]);

    await subject.clock.fire();

    expect(subject.sent).toEqual([{ token: "da1_stored", kinds: ["disk_encryption"] }]);
    expect(subject.clock.waits()).toEqual([3_600_000]);
  });

  test("a rotated token replaces the stored one", async () => {
    const subject = harness({ checkIns: [{ kind: "delivered", answer: answer("da1_rotated") }] });

    await subject.store.save(pat, stored);
    await subject.checks.setAccount(pat);
    await subject.clock.fire();

    expect(await subject.store.load(pat)).toMatchObject({ token: "da1_rotated" });
  });

  test("a check-in that brings capture jobs hands them to main with the token (ADR 0058)", async () => {
    const handed: { token: string; account: typeof pat; jobs: readonly { id: string }[] }[] = [];

    const job = {
      id: "dcj_1",
      url: "https://admin.google.com/ac/users",
      sites: ["google.com"],
      expect_text: "Users",
      account: null,
      full_page: true,
    };

    const subject = harness({
      checkIns: [
        { kind: "delivered", answer: { ...answer("da1_rotated"), capture_jobs: [job] } },
        { kind: "delivered", answer: answer() },
      ],
      onCaptureJobs: (input) => handed.push(input),
    });

    await subject.store.save(pat, stored);
    await subject.checks.setAccount(pat);
    await subject.clock.fire();

    // The jobs go with the newest token; a check-in without jobs hands nothing.
    expect(handed).toEqual([{ token: "da1_rotated", account: pat, jobs: [job] }]);

    await subject.clock.fire();

    expect(handed).toHaveLength(1);
  });

  test("signed out, nothing reports", async () => {
    const subject = harness();

    await subject.store.save(pat, stored);
    await subject.checks.setAccount(pat);
    await subject.checks.setAccount(null);

    expect(subject.clock.waits()).toEqual([]);
    expect(subject.sent).toEqual([]);

    // A code that arrives after sign-out enrols nothing.
    expect(await subject.checks.enrol("x".repeat(43), "de1_onetimecode1234567")).toBe(false);
  });

  test("a workspace switch stops the old pair and uses the new pair's token", async () => {
    const subject = harness();

    await subject.store.save(pat, stored);
    await subject.store.save(patElsewhere, { ...stored, token: "da1_elsewhere" });
    await subject.checks.setAccount(pat);
    await subject.checks.setAccount(patElsewhere);

    expect(subject.clock.waits()).toEqual([15_000]);

    await subject.clock.fire();

    expect(subject.sent.map((check) => check.token)).toEqual(["da1_elsewhere"]);
  });

  test("a check-in in flight for the old pair does not schedule another", async () => {
    const subject = harness();

    await subject.store.save(pat, stored);
    await subject.checks.setAccount(pat);
    await subject.clock.fire();
    await subject.checks.setAccount(null);

    expect(subject.clock.waits()).toEqual([]);
  });

  test("a 401 drops the token and enrols again", async () => {
    const subject = harness({ checkIns: [{ kind: "unauthorized" }] });

    await subject.store.save(pat, stored);
    await subject.checks.setAccount(pat);
    await subject.clock.fire();

    expect(await subject.store.load(pat)).toBeNull();
    expect(subject.challenges).toHaveLength(1);
    expect(subject.clock.waits()).toEqual([]);

    expect(await subject.answerNewest()).toBe(true);
    await subject.clock.fire();

    expect(subject.sent.map((check) => check.token)).toEqual(["da1_stored", "da1_token1"]);
  });

  test("a new token refused at once waits for the window instead of looping", async () => {
    const subject = harness({ checkIns: [{ kind: "unauthorized" }, { kind: "unauthorized" }] });

    await subject.store.save(pat, stored);
    await subject.checks.setAccount(pat);
    await subject.clock.fire();
    await subject.answerNewest();
    await subject.clock.fire();

    expect(subject.challenges).toHaveLength(1);
  });

  test("the same account again asks for a code at most every ten minutes", async () => {
    const subject = harness({ redeem: [{ status: "failed", message: "refused" }] });

    await subject.checks.setAccount(pat);
    await subject.answerNewest();
    await subject.checks.setAccount(pat);

    expect(subject.challenges).toHaveLength(1);
  });

  test("a check-in that is running when the member signs out sends nothing", async () => {
    const checking = gate<readonly CheckResult[]>();
    const subject = harness({ runChecks: () => checking.promise });

    await subject.store.save(pat, stored);
    await subject.checks.setAccount(pat);
    await subject.clock.fire();
    await subject.checks.setAccount(null);
    checking.open([fileVaultOn]);
    await settle();

    expect(subject.sent).toEqual([]);
    expect(subject.clock.waits()).toEqual([]);
  });

  test("a check-in that is running when the workspace switches sends nothing for the old pair", async () => {
    const checking = gate<readonly CheckResult[]>();
    let first = true;

    const subject = harness({
      runChecks: () => {
        if (!first) return Promise.resolve([fileVaultOn]);

        first = false;

        return checking.promise;
      },
    });

    await subject.store.save(pat, stored);
    await subject.checks.setAccount(pat);
    await subject.clock.fire();
    await subject.checks.setAccount(patElsewhere);
    checking.open([fileVaultOn]);
    await settle();

    expect(subject.sent).toEqual([]);
  });

  test("a token for another workspace than the pair's is refused and not kept", async () => {
    const subject = harness({
      redeem: [
        {
          status: "enrolled",
          workspaceId: patElsewhere.workspaceId,
          device: { deviceId: "dev_9", token: "da1_wrong", expectedChecks: ["disk_encryption"] },
        },
      ],
    });

    await subject.checks.setAccount(pat);

    expect(await subject.answerNewest()).toBe(false);
    expect(await subject.store.load(pat)).toBeNull();
    expect(await subject.store.load(patElsewhere)).toBeNull();
    expect(subject.clock.waits()).toEqual([]);
  });

  test("overlapping requests for the same pair ask for one code", async () => {
    const reading = gate<DeviceFacts | null>();
    const subject = harness({ deviceFacts: () => reading.promise });

    const first = subject.checks.setAccount(pat);
    const second = subject.checks.setAccount(pat);

    reading.open(facts);
    await Promise.all([first, second]);

    expect(subject.challenges).toHaveLength(1);
  });

  test("a request that finishes while a code is being redeemed asks for no second code", async () => {
    let time = 0;
    let reads = 0;
    const reading = gate<DeviceFacts | null>();
    const redeeming = gate<void>();

    const subject = harness({
      now: () => time,
      deviceFacts: () => {
        reads += 1;

        return reads === 1 ? Promise.resolve(facts) : reading.promise;
      },
      redeemGate: redeeming.promise,
    });

    await subject.checks.setAccount(pat);
    time = 11 * 60_000;

    const again = subject.checks.setAccount(pat);
    const enrolling = subject.answerNewest();

    reading.open(facts);
    await again;
    redeeming.open();

    expect(await enrolling).toBe(true);
    expect(subject.challenges).toHaveLength(1);
    expect(subject.redeemed).toHaveLength(1);
  });

  test("a computer without a hardware id never asks for a code", async () => {
    const challenges: string[] = [];

    const checks = createDeviceChecks({
      store: memoryKeystore(),
      appVersion: "0.4.0",
      deviceFacts: async () => null,
      requestCode: (challenge) => challenges.push(challenge) > 0,
      redeem: async () => ({ status: "failed", message: "unused" }),
      runChecks: async () => [],
      osVersion: async () => undefined,
      send: async () => ({ kind: "unauthorized" }),
      newRunId: () => "run",
      timers: manualTimers().timers,
      now: () => 0,
      log: () => undefined,
    });

    await checks.setAccount(pat);

    expect(challenges).toEqual([]);
  });
});

const statuses = (reports: readonly DeviceChecksState[]) => reports.map((state) => state.status);

describe("where this computer's checks stand, for the window", () => {
  test("signed out until the window names a member; enrolling, then enrolled, then checked in", async () => {
    let clock = 1_000;
    const subject = harness({ now: () => clock });

    expect(subject.checks.state()).toMatchObject({ status: "signed-out", account: null });

    await subject.checks.setAccount(pat);

    expect(subject.checks.state()).toEqual({
      status: "enrolling",
      account: pat,
      checkedInAt: null,
      message: null,
    });

    await subject.answerNewest();

    expect(subject.checks.state()).toMatchObject({ status: "enrolled", checkedInAt: null });

    clock = 5_000;
    await subject.clock.fire();

    expect(subject.checks.state()).toEqual({
      status: "enrolled",
      account: pat,
      checkedInAt: 5_000,
      message: null,
    });
    expect(subject.reports.at(-1)).toEqual(subject.checks.state());
    expect(statuses(subject.reports)).toEqual(["enrolling", "enrolled", "enrolled"]);
  });

  test("a stored token reports enrolled at once; a sign-out reports signed out", async () => {
    const subject = harness();

    await subject.store.save(pat, stored);
    await subject.checks.setAccount(pat);

    expect(statuses(subject.reports)).toEqual(["enrolled"]);

    await subject.checks.setAccount(null);

    expect(subject.checks.state()).toEqual({
      status: "signed-out",
      account: null,
      checkedInAt: null,
      message: null,
    });
  });

  test("a 401 reports enrolling again", async () => {
    const subject = harness({ checkIns: [{ kind: "unauthorized" }] });

    await subject.store.save(pat, stored);
    await subject.checks.setAccount(pat);
    await subject.clock.fire();

    expect(subject.checks.state()).toMatchObject({ status: "enrolling", account: pat });
    expect(subject.challenges).toHaveLength(1);
  });

  test("without a keystore the checks still run, with the token only in memory", async () => {
    const subject = harness({ keystore: false });

    await subject.checks.setAccount(pat);

    expect(subject.challenges).toHaveLength(1);
    expect(await subject.answerNewest()).toBe(true);
    expect(subject.checks.state()).toEqual({
      status: "enrolled",
      account: pat,
      checkedInAt: null,
      message: NO_KEYSTORE_MESSAGE,
    });

    await subject.clock.fire();

    expect(subject.sent).toEqual([{ token: "da1_token1", kinds: ["disk_encryption"] }]);
    expect(subject.checks.state()).toMatchObject({
      status: "enrolled",
      checkedInAt: 0,
      message: NO_KEYSTORE_MESSAGE,
    });
    // Nothing reached the disk: the next launch enrols again.
    expect(await subject.store.load(pat)).toBeNull();
  });

  test("a token that can't be written still checks in, and says it isn't kept", async () => {
    const subject = harness({ failWrites: true });

    await subject.checks.setAccount(pat);
    await subject.answerNewest();

    expect(subject.checks.state()).toMatchObject({
      status: "enrolled",
      message: TOKEN_NOT_KEPT_MESSAGE,
    });

    await subject.clock.fire();

    expect(subject.sent).toHaveLength(1);
  });

  test("without a hardware id the reason is reported", async () => {
    const subject = harness({ deviceFacts: async () => null });

    await subject.checks.setAccount(pat);

    expect(subject.checks.state()).toMatchObject({
      status: "unavailable",
      message: NO_HARDWARE_ID_MESSAGE,
    });
  });

  test("a pair that ended reports nothing more", async () => {
    const gateRedeem = gate<void>();
    const subject = harness({ redeemGate: gateRedeem.promise });

    await subject.checks.setAccount(pat);

    const enrolling = subject.answerNewest();

    await subject.checks.setAccount(null);
    gateRedeem.open();
    await enrolling;

    expect(subject.checks.state()).toMatchObject({ status: "signed-out" });
    expect(statuses(subject.reports)).toEqual(["enrolling", "signed-out"]);
  });
});
