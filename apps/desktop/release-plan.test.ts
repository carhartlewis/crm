import { describe, expect, test } from "bun:test";
import {
  NIGHTLY_GAP_MS,
  latestOf,
  nextVersion,
  nightlyDue,
  nightlyVersion,
  versionOfTag,
  type PublishedRelease,
} from "./release-plan.ts";

const release = (tag: string, publishedAt: string, extra: Partial<PublishedRelease> = {}) => ({
  tag,
  prerelease: tag.includes("-nightly."),
  draft: false,
  publishedAt,
  ...extra,
});

describe("release versions", () => {
  test("tags name versions, including the first desktop-v release", () => {
    expect(versionOfTag("desktop-v0.1.0")).toBe("0.1.0");
    expect(versionOfTag("v0.1.2-nightly.20261201.14")).toBe("0.1.2-nightly.20261201.14");
    expect(versionOfTag("comp-neo-1.0")).toBeNull();
  });

  test("the next version bumps the latest stable's patch unless the package floor is higher", () => {
    expect(nextVersion("0.1.0", "0.1.0")).toBe("0.1.1");
    expect(nextVersion("0.1.4", "0.2.0")).toBe("0.2.0");
    expect(nextVersion(null, "0.1.0")).toBe("0.1.0");
  });

  test("nightly versions carry the UTC date and run number, and sort as semver prereleases", () => {
    expect(nightlyVersion("0.1.1", new Date("2026-12-01T23:30:00Z"), 42)).toBe(
      "0.1.1-nightly.20261201.42",
    );
  });
});

describe("latest release of a channel", () => {
  const all = [
    release("desktop-v0.1.0", "2026-11-30T21:12:00Z"),
    release("v0.1.1-nightly.20261201.3", "2026-12-01T06:00:00Z"),
    release("v0.1.1-nightly.20261201.9", "2026-12-01T12:00:00Z"),
    release("v0.1.2", "2026-12-01T13:00:00Z", { draft: true, publishedAt: null }),
  ];

  test("stable skips nightlies and drafts; nightly takes the newest published nightly", () => {
    expect(latestOf(all, "stable")?.tag).toBe("desktop-v0.1.0");
    expect(latestOf(all, "nightly")?.tag).toBe("v0.1.1-nightly.20261201.9");
  });
});

describe("whether a scheduled nightly is due", () => {
  const now = Date.parse("2026-12-01T20:00:00Z");

  const old = release(
    "v0.1.1-nightly.20261201.3",
    new Date(now - NIGHTLY_GAP_MS - 1).toISOString(),
  );

  test("new commits, six hours on and green CI release", () => {
    expect(nightlyDue({ lastNightly: old, now, comparison: "ahead", ciPassed: true }).due).toBe(
      true,
    );
  });

  test("a recent nightly, no new commits or failing CI wait for a later tick", () => {
    const recent = { ...old, publishedAt: new Date(now - 60_000).toISOString() };

    expect(nightlyDue({ lastNightly: recent, now, comparison: "ahead", ciPassed: true })).toEqual({
      due: false,
      reason: "v0.1.1-nightly.20261201.3 is less than six hours old.",
    });
    expect(nightlyDue({ lastNightly: old, now, comparison: "identical", ciPassed: true }).due).toBe(
      false,
    );
    expect(nightlyDue({ lastNightly: old, now, comparison: "ahead", ciPassed: false }).due).toBe(
      false,
    );
  });

  test("the first nightly goes out once CI passes", () => {
    expect(
      nightlyDue({ lastNightly: undefined, now, comparison: undefined, ciPassed: true }).due,
    ).toBe(true);
  });
});
