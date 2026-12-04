import { describe, expect, test } from "bun:test";
import type { DeviceChecksAccount, DeviceChecksBridge } from "@comp/core/desktop";
import {
  deviceAccount,
  reportDeviceAccount,
  type SessionLike,
  watchDeviceChecks,
} from "./device-checks.ts";

const signedIn = (workspace: string | null): SessionLike => ({
  user: { id: "usr_pat" },
  session: { activeOrganizationId: workspace },
});

function fakeBridge() {
  const accounts: (DeviceChecksAccount | null)[] = [];
  const enrolled: { challenge: string; code: string }[] = [];
  let listener: ((challenge: string) => void) | null = null;

  const bridge: DeviceChecksBridge = {
    setAccount: (account) => void accounts.push(account),
    onCodeRequest: (next) => {
      listener = next;

      return () => {
        listener = null;
      };
    },
    enrol: async (challenge, code) => void enrolled.push({ challenge, code }),
  };

  return {
    bridge,
    accounts,
    enrolled,
    ask: (challenge: string) => listener?.(challenge),
    listening: () => listener !== null,
  };
}

/** Lets the promises the watcher started settle: a few turns of the event loop. */
const settle = (turns = 5): Promise<void> =>
  turns === 0
    ? Promise.resolve()
    : new Promise((resolve) => setImmediate(resolve)).then(() => settle(turns - 1));

describe("device checks from the desktop window", () => {
  test("reports the member and active workspace, null when signed out, nothing when unknown", () => {
    const fake = fakeBridge();

    reportDeviceAccount(fake.bridge, undefined);
    reportDeviceAccount(fake.bridge, signedIn("ws_acme"));
    reportDeviceAccount(fake.bridge, signedIn(null));
    reportDeviceAccount(fake.bridge, null);

    expect(fake.accounts).toEqual([{ userId: "usr_pat", workspaceId: "ws_acme" }, null, null]);
    expect(deviceAccount(signedIn("ws_acme"))).toEqual({
      userId: "usr_pat",
      workspaceId: "ws_acme",
    });
  });

  test("answers main's challenge with a code from its own session", async () => {
    const fake = fakeBridge();
    const asked: string[] = [];

    const stop = watchDeviceChecks({
      bridge: fake.bridge,
      readSession: () => signedIn("ws_acme"),
      requestCode: async (challenge) => {
        asked.push(challenge);

        return { code: "de1_code", workspaceId: "ws_acme" };
      },
    });

    fake.ask("challenge-1");
    await settle();

    expect(asked).toEqual(["challenge-1"]);
    expect(fake.enrolled).toEqual([{ challenge: "challenge-1", code: "de1_code" }]);

    stop();
    expect(fake.listening()).toBe(false);
  });

  test("drops a code when the window moved to another workspace meanwhile", async () => {
    const fake = fakeBridge();
    let session = signedIn("ws_acme");

    watchDeviceChecks({
      bridge: fake.bridge,
      readSession: () => session,
      requestCode: async () => {
        session = signedIn("ws_other");

        return { code: "de1_code", workspaceId: "ws_other" };
      },
    });

    fake.ask("challenge-1");
    await settle();

    expect(fake.enrolled).toEqual([]);
  });

  test("drops a code the API minted for another workspace than the window's", async () => {
    const fake = fakeBridge();

    // The server switched workspace before the window's cached session caught up.
    watchDeviceChecks({
      bridge: fake.bridge,
      readSession: () => signedIn("ws_acme"),
      requestCode: async () => ({ code: "de1_code", workspaceId: "ws_other" }),
    });

    fake.ask("challenge-1");
    await settle();

    expect(fake.enrolled).toEqual([]);
  });

  test("signed out, it asks the API for nothing", async () => {
    const fake = fakeBridge();
    const asked: string[] = [];

    watchDeviceChecks({
      bridge: fake.bridge,
      readSession: () => null,
      requestCode: async (challenge) => {
        asked.push(challenge);

        return { code: "de1_code", workspaceId: "ws_acme" };
      },
    });

    fake.ask("challenge-1");
    await settle();

    expect(asked).toEqual([]);
  });
});
