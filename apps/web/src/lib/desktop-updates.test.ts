import type { DesktopUpdateState } from "@comp/core/desktop";
import { describe, expect, test } from "bun:test";
import { describeDesktopUpdate } from "./desktop-updates.ts";

const base: DesktopUpdateState = {
  status: "idle",
  track: "stable",
  currentVersion: "0.1.0",
  version: null,
  percent: null,
  checkedAt: null,
  message: null,
};

describe("describeDesktopUpdate", () => {
  test("a download in progress shows its version and progress", () => {
    expect(
      describeDesktopUpdate({ ...base, status: "downloading", version: "0.2.0", percent: 40 }),
    ).toBe("Downloading version 0.2.0… 40%");
  });

  test("a downloaded update asks for a restart", () => {
    expect(describeDesktopUpdate({ ...base, status: "downloaded", version: "0.2.0" })).toBe(
      "Version 0.2.0 is ready. Restart to finish updating.",
    );
  });

  test("disabled and failed states show the desktop's own reason", () => {
    const message = "Move Comp AI to your Applications folder to get updates.";

    expect(describeDesktopUpdate({ ...base, status: "disabled", message })).toBe(message);
    expect(describeDesktopUpdate({ ...base, status: "error", message })).toBe(message);
  });
});
