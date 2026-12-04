import { describe, expect, test } from "bun:test";
import { CHECK_EVERY_MS, FIRST_CHECK_MS, startUpdater } from "./updater.ts";

function updater() {
  let checks = 0;

  return {
    get checks() {
      return checks;
    },
    target: {
      autoDownload: false,
      autoInstallOnAppQuit: false,
      checkForUpdates: async () => {
        checks += 1;

        return null;
      },
    },
  };
}

describe("updates", () => {
  test("a packaged Mac checks 15 s after launch and every 4 hours, installing on quit", () => {
    const fake = updater();
    const timers: number[] = [];

    const started = startUpdater({
      updater: fake.target,
      packaged: true,
      platform: "darwin",
      log: () => {},
      setTimer: (run, ms) => {
        timers.push(ms);
        run();
      },
      setRepeat: (_run, ms) => timers.push(ms),
    });

    expect(started).toBe(true);
    expect(timers).toEqual([FIRST_CHECK_MS, CHECK_EVERY_MS]);
    expect(fake.checks).toBe(1);
    expect(fake.target.autoInstallOnAppQuit).toBe(true);
  });

  test("a dev build and Linux never check", () => {
    const fake = updater();

    expect(
      startUpdater({ updater: fake.target, packaged: false, platform: "darwin", log: () => {} }),
    ).toBe(false);
    expect(
      startUpdater({ updater: fake.target, packaged: true, platform: "linux", log: () => {} }),
    ).toBe(false);
    expect(fake.checks).toBe(0);
  });
});
