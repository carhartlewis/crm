import { describe, expect, test } from "bun:test";
import type { DeviceChecksBridge, DeviceChecksState } from "@comp/core/desktop";
import {
  createThisComputerStore,
  DESKTOP_DEVICE_HINT,
  devicesPlace,
  devicesTabCopy,
  thisComputerLine,
} from "./this-computer.ts";

const viewer = { userId: "usr_pat", workspaceId: "ws_acme" };
const NOW = Date.parse("2026-12-03T12:00:00.000Z");

const state = (overrides: Partial<DeviceChecksState> = {}): DeviceChecksState => ({
  status: "enrolled",
  account: viewer,
  checkedInAt: NOW - 5 * 60_000,
  message: null,
  ...overrides,
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

function fakeBridge(answer: DeviceChecksState) {
  let listener: ((state: DeviceChecksState) => void) | null = null;

  const bridge: DeviceChecksBridge = {
    setAccount: () => undefined,
    onCodeRequest: () => () => undefined,
    enrol: async () => undefined,
    state: async () => answer,
    onState: (next) => {
      listener = next;

      return () => {
        listener = null;
      };
    },
  };

  return {
    bridge,
    push: (next: DeviceChecksState) => listener?.(next),
    listening: () => !!listener,
  };
}

describe("where the Devices tab runs", () => {
  test("inside the desktop app only when the bridge has device checks", () => {
    const fake = fakeBridge(state());

    expect(devicesPlace(undefined)).toBe("browser");
    expect(devicesPlace({})).toBe("browser");
    expect(devicesPlace({ deviceChecks: fake.bridge })).toBe("desktop");
  });
});

describe("this computer's state from main", () => {
  test("reads main's answer, then each pushed state, and lets go when nobody reads", async () => {
    const fake = fakeBridge(state({ status: "enrolling", checkedInAt: null }));
    const store = createThisComputerStore(() => fake.bridge);
    let calls = 0;

    const stop = store.subscribe(() => {
      calls += 1;
    });

    await settle();

    expect(store.snapshot()?.status).toBe("enrolling");

    fake.push(state());

    expect(store.snapshot()?.status).toBe("enrolled");
    expect(calls).toBe(2);

    stop();

    expect(fake.listening()).toBe(false);
  });

  test("a pushed state beats a slower answer", async () => {
    const fake = fakeBridge(state({ status: "enrolling", checkedInAt: null }));
    const store = createThisComputerStore(() => fake.bridge);

    store.subscribe(() => undefined);
    fake.push(state());
    await settle();

    expect(store.snapshot()?.status).toBe("enrolled");
  });

  test("a browser or an older desktop build stays unknown", () => {
    const older: DeviceChecksBridge = {
      setAccount: () => undefined,
      onCodeRequest: () => () => undefined,
      enrol: async () => undefined,
    };

    for (const bridge of [undefined, older]) {
      const store = createThisComputerStore(() => bridge);

      store.subscribe(() => undefined)();

      expect(store.snapshot()).toBeNull();
    }
  });
});

describe("what the Devices tab says", () => {
  test("in a browser, your own sheet offers the desktop app as Comp AI with device checks", () => {
    const copy = devicesTabCopy({
      place: "browser",
      own: true,
      hasDevices: false,
      state: null,
      viewer,
      now: NOW,
    });

    expect(copy).toEqual({
      empty: `No devices yet. ${DESKTOP_DEVICE_HINT}`,
      thisComputer: null,
      download: true,
    });
    expect(DESKTOP_DEVICE_HINT).toContain("Comp AI for desktop is this app");
    expect(
      devicesTabCopy({
        place: "browser",
        own: true,
        hasDevices: true,
        state: null,
        viewer,
        now: NOW,
      }).download,
    ).toBe(false);
  });

  test("inside the desktop app, your own sheet shows this computer and never a download", () => {
    const copy = devicesTabCopy({
      place: "desktop",
      own: true,
      hasDevices: false,
      state: state(),
      viewer,
      now: NOW,
    });

    expect(copy.download).toBe(false);
    expect(copy.empty).toBe("No devices yet.");
    expect(copy.thisComputer).toBe(
      "This computer reports its checks while Comp AI is open. Last checked in 5m ago.",
    );
    expect(`${copy.empty} ${copy.thisComputer}`).not.toMatch(/install|download/i);
  });

  test("inside the desktop app, someone else's sheet is just their list", () => {
    for (const place of ["desktop", "browser"] as const) {
      const copy = devicesTabCopy({
        place,
        own: false,
        hasDevices: false,
        state: state(),
        viewer,
        now: NOW,
      });

      expect(copy.thisComputer).toBeNull();
      expect(copy.download).toBe(false);
    }

    expect(
      devicesTabCopy({
        place: "desktop",
        own: false,
        hasDevices: false,
        state: null,
        viewer,
        now: NOW,
      }).empty,
    ).toBe("No devices yet.");
  });

  test("each state of this computer reads as one line", () => {
    const reports = "This computer reports its checks while Comp AI is open.";

    expect(thisComputerLine(null, viewer, NOW)).toBe(reports);
    expect(thisComputerLine(state({ checkedInAt: null }), viewer, NOW)).toBe(
      `${reports} Its first check runs shortly.`,
    );
    expect(thisComputerLine(state({ checkedInAt: NOW - 10_000 }), viewer, NOW)).toBe(
      `${reports} Last checked in just now.`,
    );
    expect(thisComputerLine(state({ status: "enrolling", checkedInAt: null }), viewer, NOW)).toBe(
      `Adding this computer to your devices. ${reports}`,
    );
    expect(
      thisComputerLine(
        state({ status: "off", account: null, message: "Device checks are off in this build." }),
        viewer,
        NOW,
      ),
    ).toBe("Device checks are off in this build.");
    expect(
      thisComputerLine(state({ status: "unavailable", message: "No keychain." }), viewer, NOW),
    ).toBe("This computer can't report its checks. No keychain.");
    // Enrolled without a keystore: the checks run, and the line says the token isn't kept.
    expect(
      thisComputerLine(state({ checkedInAt: null, message: "No keychain." }), viewer, NOW),
    ).toBe(`${reports} Its first check runs shortly. No keychain.`);
    // A state for another member or workspace says nothing about this viewer's computer.
    expect(
      thisComputerLine(
        state({ account: { userId: "usr_sam", workspaceId: "ws_acme" } }),
        viewer,
        NOW,
      ),
    ).toBe(reports);
  });
});
