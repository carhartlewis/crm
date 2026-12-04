import { describe, expect, it } from "bun:test";
import { GNOME_SCREEN_LOCK_HINT } from "../shared/constants.ts";
import { DEVICE_CHECK_TYPES, type DevicePlatform } from "../shared/types.ts";
import { CHECKS, checksFor } from "./registry.ts";

const WINDOWS: DevicePlatform = "windows";

const LINUX: DevicePlatform = "linux";

/** The order the window lists a machine's checks in, which is `DEVICE_CHECK_TYPES`. */
const TYPES = CHECKS.map((check) => check.type);

function typesFor(platform: DevicePlatform): string[] {
  return checksFor(platform).map((check) => check.type);
}

describe("checksFor", () => {
  it("returns exactly the five Windows checks", () => {
    expect(typesFor(WINDOWS)).toEqual([
      "disk_encryption",
      "screen_lock",
      "password_policy",
      "firewall",
      "antivirus",
    ]);
  });

  it("returns exactly the four Linux checks", () => {
    expect(typesFor(LINUX)).toEqual(["disk_encryption", "screen_lock", "firewall", "antivirus"]);
  });

  it("checks a Mac's disk encryption and firewall", () => {
    expect(typesFor("macos")).toEqual(["disk_encryption", "firewall"]);
  });

  it("never returns the same check type twice on one platform", () => {
    for (const platform of ["macos", "windows", "linux"] as const) {
      const types = typesFor(platform);

      expect(new Set(types).size).toBe(types.length);
    }
  });

  it("names only platforms the agent builds for", () => {
    for (const check of CHECKS) {
      expect(check.platforms.length).toBeGreaterThan(0);

      for (const platform of check.platforms) {
        expect(["macos", "windows", "linux"]).toContain(platform);
      }
    }
  });

  it("declares a type the API knows", () => {
    for (const check of CHECKS) {
      expect(DEVICE_CHECK_TYPES).toContain(check.type);
    }
  });

  it("gives every check a label, a bounded command and a time budget", () => {
    for (const check of CHECKS) {
      expect(check.label.length).toBeGreaterThan(0);
      expect(check.command.length).toBeGreaterThan(0);
      expect(check.command.length).toBeLessThanOrEqual(100);
      expect(check.timeoutMs).toBeGreaterThan(0);
      expect(check.describe.length).toBeGreaterThan(0);
      expect(check.value.length).toBeGreaterThan(0);
    }
  });
});

describe("fix declarations", () => {
  it("declares Windows fixes with ms-settings:, the only scheme main opens there", () => {
    for (const check of checksFor(WINDOWS)) {
      for (const url of check.fix?.settingsUrls ?? []) {
        expect(url.startsWith("ms-settings:")).toBe(true);
      }
    }
  });

  it("keeps every Windows check fixable from the window", () => {
    for (const check of checksFor(WINDOWS)) {
      expect(check.fix?.label.length).toBeGreaterThan(0);
      expect(check.fix?.sentence.length).toBeGreaterThan(0);
    }
  });

  it("declares no Linux fix but GNOME's screen lock", () => {
    for (const check of checksFor(LINUX)) {
      const urls = check.fix?.settingsUrls ?? [];

      for (const url of urls) expect(url).toBe(GNOME_SCREEN_LOCK_HINT);

      if (check.type !== "screen_lock") expect(urls).toEqual([]);
    }
  });

  it("keeps the Mac's FileVault fix", () => {
    for (const url of checksFor("macos")[0]?.fix?.settingsUrls ?? []) {
      expect(url.startsWith("x-apple.systempreferences:")).toBe(true);
    }
  });
});

describe("CHECKS", () => {
  it("lists every type once per platform it runs on", () => {
    expect(TYPES.filter((type) => type === "disk_encryption")).toHaveLength(3);
    expect(TYPES.filter((type) => type === "screen_lock")).toHaveLength(2);
    expect(TYPES.filter((type) => type === "password_policy")).toHaveLength(1);
    expect(TYPES.filter((type) => type === "firewall")).toHaveLength(3);
    expect(TYPES.filter((type) => type === "antivirus")).toHaveLength(2);
  });
});
