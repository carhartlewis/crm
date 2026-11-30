import type { DesktopUpdateState } from "@crm/core/desktop";
import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import {
  UPDATE_POLL_INTERVAL_MS,
  UPDATE_STARTUP_DELAY_MS,
  createUpdates,
  initialUpdateState,
  reduceUpdate,
  updateErrorMessage,
  updatesDisabledReason,
  type Updater,
} from "./updates.ts";

class FakeUpdater extends EventEmitter implements Updater {
  checks = 0;
  installs = 0;
  result: () => Promise<object | null> = () => Promise.resolve(null);

  checkForUpdates() {
    this.checks++;

    return this.result();
  }

  quitAndInstall() {
    this.installs++;
  }
}

async function setup(disabled: string | null = null) {
  const updater = new FakeUpdater();
  const published: DesktopUpdateState[] = [];
  const timers: { kind: "timeout" | "interval"; ms: number; run: () => void }[] = [];
  let clock = 1000;

  let loads = 0;

  const updates = createUpdates({
    load: () => {
      loads++;

      return Promise.resolve(updater);
    },
    currentVersion: "1.0.0",
    disabled,
    now: () => clock,
    setTimeout: (run, ms) => timers.push({ kind: "timeout", ms, run }),
    setInterval: (run, ms) => timers.push({ kind: "interval", ms, run }),
    publish: (state) => published.push(state),
  });

  await updates.ready();

  return {
    updater,
    updates,
    loads: () => loads,
    published,
    timers,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

describe("desktop updates", () => {
  test("a found update downloads in the background and waits for a restart", async () => {
    const { updater, updates, published } = await setup();

    updater.emit("checking-for-update");
    updater.emit("update-available", { version: "1.1.0" });
    updater.emit("download-progress", { percent: 42.4 });
    updater.emit("update-downloaded", { version: "1.1.0" });

    expect(published.map((state) => state.status)).toEqual([
      "checking",
      "downloading",
      "downloading",
      "downloaded",
    ]);
    expect(published[2]?.percent).toBe(42);
    expect(updates.state()).toMatchObject({ status: "downloaded", version: "1.1.0", percent: 100 });

    updates.install();
    expect(updater.installs).toBe(1);
  });

  test("restart does nothing until an update is downloaded", async () => {
    const { updater, updates } = await setup();

    updater.emit("update-available", { version: "1.1.0" });
    updates.install();

    expect(updater.installs).toBe(0);
  });

  test("a downloaded update survives later checks and their failures", async () => {
    const { updater, updates, tick } = await setup();

    updater.emit("update-downloaded", { version: "1.1.0" });
    tick(5000);
    updater.emit("checking-for-update");
    updater.emit("error", new Error("getaddrinfo ENOTFOUND github.com"));
    updater.emit("update-not-available");

    expect(updates.state()).toMatchObject({
      status: "downloaded",
      version: "1.1.0",
      checkedAt: 6000,
      message: null,
    });
  });

  test("a newer release replaces a downloaded one", async () => {
    const { updater, updates } = await setup();

    updater.emit("update-downloaded", { version: "1.1.0" });
    updater.emit("update-available", { version: "1.2.0" });

    expect(updates.state()).toMatchObject({ status: "downloading", version: "1.2.0", percent: 0 });
  });

  test("failures show one sentence, not the updater's error", async () => {
    const { updater, updates } = await setup();

    updater.emit("error", new Error("HttpError: 404\n<!DOCTYPE html>... stack"));

    expect(updates.state()).toMatchObject({
      status: "error",
      message: "The update check failed. Try again later.",
    });
  });

  test("checks start 15 seconds after launch, then every four hours", async () => {
    const { updater, updates, timers } = await setup();

    updates.start();

    expect(timers.map(({ kind, ms }) => ({ kind, ms }))).toEqual([
      { kind: "timeout", ms: UPDATE_STARTUP_DELAY_MS },
      { kind: "interval", ms: UPDATE_POLL_INTERVAL_MS },
    ]);
    expect(UPDATE_STARTUP_DELAY_MS).toBe(15_000);
    expect(UPDATE_POLL_INTERVAL_MS).toBe(14_400_000);

    for (const timer of timers) timer.run();
    // Both timers' checks join one request.
    await updates.check();
    expect(updater.checks).toBe(1);
  });

  test("overlapping checks share one request", async () => {
    const { updater, updates } = await setup();
    const gate = Promise.withResolvers<null>();
    updater.result = () => gate.promise;

    const first = updates.check();
    const second = updates.check();
    await Bun.sleep(0);
    updater.emit("update-not-available");
    gate.resolve(null);

    expect(await first).toMatchObject({ status: "up-to-date" });
    expect(await second).toBe(await first);
    expect(updater.checks).toBe(1);

    updater.result = () => Promise.resolve(null);
    await updates.check();
    expect(updater.checks).toBe(2);
  });

  test("a rejected check without an error event still reports the failure", async () => {
    const { updater, updates } = await setup();
    updater.result = () => Promise.reject(new Error("net::ERR_INTERNET_DISCONNECTED"));

    expect(await updates.check()).toMatchObject({
      status: "error",
      message: "Couldn't reach the update server. Check your connection and try again.",
    });
  });

  test("a check while downloading leaves the download alone", async () => {
    const { updater, updates } = await setup();

    updater.emit("update-available", { version: "1.1.0" });
    await updates.check();

    expect(updater.checks).toBe(0);
  });

  test("disabled copies never check, listen or publish", async () => {
    const { updater, updates, published, timers, loads } = await setup(
      "Updates are off in development builds.",
    );

    updates.start();
    await updates.check();
    updater.emit("update-downloaded", { version: "1.1.0" });

    expect(loads()).toBe(0);
    expect(updater.checks).toBe(0);
    expect(updater.listenerCount("update-downloaded")).toBe(0);
    expect(timers).toEqual([]);
    expect(published).toEqual([]);
    expect(updates.state()).toEqual(
      initialUpdateState("1.0.0", "Updates are off in development builds."),
    );
  });

  test("the reducer leaves a disabled state alone", async () => {
    const disabled = initialUpdateState("1.0.0", "off");

    expect(reduceUpdate(disabled, { type: "checking" }, 1)).toBe(disabled);
  });
});

describe("when updates are off", () => {
  test("development builds, Linux, and apps outside Applications on macOS", async () => {
    const base = { packaged: true, platform: "darwin" as const, inApplicationsFolder: true };

    expect(updatesDisabledReason(base)).toBeNull();
    expect(
      updatesDisabledReason({ ...base, platform: "win32", inApplicationsFolder: false }),
    ).toBeNull();
    expect(updatesDisabledReason({ ...base, packaged: false })).toBe(
      "Updates are off in development builds.",
    );
    expect(updatesDisabledReason({ ...base, platform: "linux" })).toBe(
      "Updates aren't available on this platform yet.",
    );
    expect(updatesDisabledReason({ ...base, inApplicationsFolder: false })).toBe(
      "Move Comp AI to your Applications folder to get updates.",
    );
  });
});

describe("update error messages", () => {
  test("network, signature and location failures read as plain sentences", async () => {
    expect(updateErrorMessage("getaddrinfo EAI_AGAIN api.github.com")).toMatch(/connection/);
    expect(updateErrorMessage("Code signature at URL did not pass validation")).toMatch(
      /signature/,
    );
    expect(updateErrorMessage("Cannot update while running on a read-only volume")).toMatch(
      /Applications/,
    );
  });
});
