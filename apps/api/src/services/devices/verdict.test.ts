import { describe, expect, test } from "bun:test";
import type { DeviceCheckClaim } from "@comp/core/api";
import {
  clampObservedAt,
  expectedChecks,
  judgeOsVersion,
  overallStatus,
  verdictOf,
  verifyClaim,
} from "./verdict.ts";

const now = new Date("2026-12-03T12:00:00.000Z");

interface ClaimChange extends Partial<DeviceCheckClaim["evidence"]> {
  readonly reason?: DeviceCheckClaim["reason"];
}

function claim(
  kind: DeviceCheckClaim["kind"],
  status: DeviceCheckClaim["status"],
  stdout: string,
  change: ClaimChange = {},
): DeviceCheckClaim {
  const { reason, ...evidence } = change;

  const base: DeviceCheckClaim = {
    kind,
    status,
    observed_at: now.toISOString(),
    evidence: { command: "probe", exit_code: 0, stdout, duration_ms: 12, ...evidence },
  };

  return reason === undefined ? base : { ...base, reason };
}

interface DefenderReport {
  readonly RealTimeProtectionEnabled: boolean | string;
  readonly AntivirusSignatureAge?: number;
}

const defender = (report: DefenderReport, status: DeviceCheckClaim["status"]) =>
  verifyClaim(claim("antivirus", status, JSON.stringify(report)), "windows").status;

interface ProfileReport {
  readonly Name: string;
  readonly Enabled: boolean;
}

const profiles = (
  report: ProfileReport | readonly ProfileReport[],
  status: DeviceCheckClaim["status"],
) => verifyClaim(claim("firewall", status, JSON.stringify(report)), "windows").status;

interface ScreenSaverReport {
  readonly ScreenSaveTimeOut?: number;
  readonly ScreenSaverIsSecure?: 0 | 1;
  readonly ScreenSaveActive?: 0 | 1;
}

interface WindowsLockReport extends ScreenSaverReport {
  readonly InactivityTimeoutSecs?: number;
  readonly Policy?: ScreenSaverReport;
}

const lock = (report: WindowsLockReport, status: DeviceCheckClaim["status"]) =>
  verifyClaim(claim("screen_lock", status, JSON.stringify(report)), "windows").status;

interface GnomeReport {
  readonly desktop: string | null;
  readonly lockEnabled?: boolean;
  readonly idleDelaySeconds?: number;
  readonly lockDelaySeconds?: number;
}

const gnome = (report: GnomeReport, status: DeviceCheckClaim["status"]) =>
  verifyClaim(claim("screen_lock", status, JSON.stringify(report)), "linux").status;

/** An lsblk tree whose root mount sits under a node of the given type. */
const tree = (rootType: string) =>
  JSON.stringify({
    blockdevices: [
      {
        type: "disk",
        mountpoint: null,
        children: [
          { type: rootType, mountpoint: null, children: [{ type: "lvm", mountpoint: "/" }] },
        ],
      },
    ],
  });

describe("expected checks per platform", () => {
  test("a Mac reports disk encryption and its firewall; the API judges its OS", () => {
    expect(expectedChecks("macos")).toEqual(["disk_encryption", "firewall", "os_up_to_date"]);
  });

  test("Windows has every check", () => {
    expect(expectedChecks("windows")).toEqual([
      "disk_encryption",
      "screen_lock",
      "password_policy",
      "firewall",
      "antivirus",
      "os_up_to_date",
    ]);
  });

  test("Linux has no OS rule", () => {
    expect(expectedChecks("linux")).toEqual([
      "disk_encryption",
      "screen_lock",
      "firewall",
      "antivirus",
    ]);
  });
});

describe("FileVault", () => {
  test("On with exit 0 passes; Off fails", () => {
    expect(verifyClaim(claim("disk_encryption", "pass", "FileVault is On."), "macos")).toEqual({
      status: "pass",
      reason: "enabled",
    });

    expect(verifyClaim(claim("disk_encryption", "fail", "FileVault is Off."), "macos")).toEqual({
      status: "fail",
      reason: "disabled",
    });
  });

  test("a pass that the output does not support is unverifiable", () => {
    for (const evidence of [
      claim("disk_encryption", "pass", "FileVault is Off."),
      claim("disk_encryption", "pass", "FileVault is On.", { exit_code: 1 }),
      claim("disk_encryption", "pass", "FileVault is On.\nFileVault is Off."),
    ]) {
      expect(verifyClaim(evidence, "macos")).toEqual({
        status: "unknown",
        reason: "unverifiable",
      });
    }
  });

  test("Off with deferred enablement is not a measured fail", () => {
    expect(
      verifyClaim(
        claim("disk_encryption", "fail", "FileVault is Off.\nDeferred enablement appears active."),
        "macos",
      ),
    ).toEqual({ status: "unknown", reason: "unverifiable" });
  });

  test("an unknown claim keeps the agent's failure reason", () => {
    expect(
      verifyClaim(claim("disk_encryption", "unknown", "", { reason: "timed_out" }), "macos"),
    ).toEqual({ status: "unknown", reason: "timed_out" });

    expect(
      verifyClaim(claim("disk_encryption", "unknown", "", { reason: "enabled" }), "macos"),
    ).toEqual({ status: "unknown", reason: "unrecognized_output" });
  });
});

describe("the macOS firewall", () => {
  test("State 1 or 2 passes, State 0 fails", () => {
    expect(
      verifyClaim(claim("firewall", "pass", "Firewall is enabled. (State = 1)"), "macos").status,
    ).toBe("pass");
    expect(
      verifyClaim(claim("firewall", "pass", "Firewall is enabled. (State = 2)"), "macos").status,
    ).toBe("pass");
    expect(
      verifyClaim(claim("firewall", "fail", "Firewall is disabled. (State = 0)"), "macos").status,
    ).toBe("fail");
    expect(
      verifyClaim(claim("firewall", "pass", "Firewall is disabled. (State = 0)"), "macos").status,
    ).toBe("unknown");
  });
});

describe("Windows", () => {
  test("BitLocker reads one On or Off line", () => {
    expect(verifyClaim(claim("disk_encryption", "pass", "On\r\n"), "windows").status).toBe("pass");
    expect(verifyClaim(claim("disk_encryption", "fail", "0"), "windows").status).toBe("fail");
    expect(verifyClaim(claim("disk_encryption", "pass", "On\nOff"), "windows").status).toBe(
      "unknown",
    );
  });

  test("Defender needs real-time protection and signatures at most 7 days old", () => {
    expect(defender({ RealTimeProtectionEnabled: true, AntivirusSignatureAge: 1 }, "pass")).toBe(
      "pass",
    );
    expect(defender({ RealTimeProtectionEnabled: true, AntivirusSignatureAge: 9 }, "fail")).toBe(
      "fail",
    );
    expect(defender({ RealTimeProtectionEnabled: false }, "fail")).toBe("fail");
    expect(defender({ RealTimeProtectionEnabled: true }, "pass")).toBe("unknown");
    expect(defender({ RealTimeProtectionEnabled: "yes" }, "pass")).toBe("unknown");
  });

  test("every firewall profile enabled passes", () => {
    expect(
      profiles(
        [
          { Name: "Domain", Enabled: true },
          { Name: "Public", Enabled: true },
        ],
        "pass",
      ),
    ).toBe("pass");
    expect(profiles({ Name: "Public", Enabled: false }, "fail")).toBe("fail");
    expect(profiles([], "pass")).toBe("unknown");
  });

  test("the screen lock: an inactivity limit, else a secure screensaver within 5 minutes", () => {
    expect(lock({ InactivityTimeoutSecs: 300 }, "pass")).toBe("pass");
    expect(lock({ InactivityTimeoutSecs: 900 }, "fail")).toBe("fail");
    expect(
      lock({ ScreenSaveTimeOut: 240, ScreenSaverIsSecure: 1, ScreenSaveActive: 1 }, "pass"),
    ).toBe("pass");
    expect(
      lock({ ScreenSaveTimeOut: 240, ScreenSaverIsSecure: 1, ScreenSaveActive: 0 }, "fail"),
    ).toBe("fail");
    expect(
      lock(
        {
          ScreenSaveTimeOut: 240,
          ScreenSaverIsSecure: 1,
          ScreenSaveActive: 1,
          Policy: { ScreenSaveTimeOut: 1200 },
        },
        "fail",
      ),
    ).toBe("fail");
    expect(lock({ ScreenSaveTimeOut: 0 }, "pass")).toBe("unknown");
  });

  test("a minimum password length of 8 from net accounts, also localized", () => {
    expect(
      verifyClaim(claim("password_policy", "pass", "Minimum password length:   12\r\n"), "windows")
        .status,
    ).toBe("pass");
    expect(
      verifyClaim(
        claim(
          "password_policy",
          "fail",
          "Abmeldung erzwingen: Nie\nMinimales Kennwortalter: 0\nMaximales Kennwortalter: 42\nMinimale Kennwortlänge: 0\n",
        ),
        "windows",
      ).status,
    ).toBe("fail");
  });
});

describe("Linux", () => {
  test("disk encryption: the root mount sits under a crypt device", () => {
    expect(verifyClaim(claim("disk_encryption", "pass", tree("crypt")), "linux").status).toBe(
      "pass",
    );
    expect(verifyClaim(claim("disk_encryption", "fail", tree("part")), "linux").status).toBe(
      "fail",
    );
  });

  test("the firewall from ufw, firewalld or nft", () => {
    expect(verifyClaim(claim("firewall", "pass", "Status: active"), "linux").status).toBe("pass");
    expect(
      verifyClaim(
        claim("firewall", "fail", "not running", {
          command: "firewall-cmd --state",
          exit_code: 252,
        }),
        "linux",
      ).status,
    ).toBe("fail");
    expect(
      verifyClaim(
        claim("firewall", "pass", "ENABLED=yes", { command: "cat /etc/ufw/ufw.conf" }),
        "linux",
      ).status,
    ).toBe("pass");

    const ruleset = [
      "table inet filter {",
      "chain input {",
      "type filter hook input priority filter; policy accept;",
      'tcp dport 22 accept comment "drop handled"',
      "}",
      "}",
    ].join("\n");

    expect(
      verifyClaim(claim("firewall", "fail", ruleset, { command: "nft list ruleset" }), "linux")
        .status,
    ).toBe("fail");
    expect(
      verifyClaim(
        claim("firewall", "pass", ruleset.replace("policy accept", "policy drop"), {
          command: "nft list ruleset",
        }),
        "linux",
      ).status,
    ).toBe("pass");
  });

  test("the GNOME screen lock and ClamAV", () => {
    expect(
      gnome(
        { desktop: "GNOME", lockEnabled: true, idleDelaySeconds: 300, lockDelaySeconds: 0 },
        "pass",
      ),
    ).toBe("pass");
    expect(gnome({ desktop: "KDE", lockEnabled: true, idleDelaySeconds: 60 }, "pass")).toBe(
      "unknown",
    );

    expect(verifyClaim(claim("antivirus", "pass", "active"), "linux").status).toBe("pass");
    expect(
      verifyClaim(claim("antivirus", "fail", "inactive", { exit_code: 3 }), "linux").status,
    ).toBe("fail");
  });
});

describe("OS up to date", () => {
  test("a supported macOS or Windows release passes, an older one fails", () => {
    expect(judgeOsVersion("macos", "26.1").status).toBe("pass");
    expect(judgeOsVersion("macos", "15.7.2").status).toBe("pass");
    expect(judgeOsVersion("macos", "14.6").status).toBe("fail");
    expect(judgeOsVersion("windows", "10.0.26200").status).toBe("pass");
    expect(judgeOsVersion("windows", "10.0.22631").status).toBe("fail");
  });

  test("an unreadable version, or Linux, is unverifiable", () => {
    expect(judgeOsVersion("macos", "Unknown")).toEqual({
      status: "unknown",
      reason: "unverifiable",
    });
    expect(judgeOsVersion("linux", "6.8.0-45-generic").status).toBe("unknown");
  });
});

describe("a check-in's verdict", () => {
  test("every expected check gets a result; a left-out check is not reported", () => {
    const checks = verdictOf(
      [claim("disk_encryption", "fail", "FileVault is Off.")],
      "macos",
      "14.2",
      now,
    );

    expect(checks.map((check) => [check.kind, check.status, check.reason])).toEqual([
      ["disk_encryption", "fail", "disabled"],
      ["firewall", "unknown", "not_reported"],
      ["os_up_to_date", "fail", "disabled"],
    ]);
    expect(overallStatus(checks)).toBe("fail");
  });

  test("a claim for a check the platform has no rule for is ignored", () => {
    const checks = verdictOf(
      [
        claim("disk_encryption", "pass", "FileVault is On."),
        claim("firewall", "pass", "Firewall is enabled. (State = 1)"),
        claim("password_policy", "pass", "Minimum password length: 12"),
      ],
      "macos",
      "26.1",
      now,
    );

    expect(checks.map((check) => check.kind)).toEqual([
      "disk_encryption",
      "firewall",
      "os_up_to_date",
    ]);
    expect(overallStatus(checks)).toBe("pass");
  });

  test("the status: any fail fails, all passes pass, else unknown, and none is unknown", () => {
    expect(overallStatus([{ status: "pass" }, { status: "unknown" }])).toBe("unknown");
    expect(overallStatus([])).toBe("unknown");
  });

  test("an observation time from the future or the distant past becomes the server's", () => {
    expect(clampObservedAt("2026-12-03T11:00:00.000Z", now)).toEqual(
      new Date("2026-12-03T11:00:00.000Z"),
    );
    expect(clampObservedAt("2026-12-04T12:00:00.000Z", now)).toEqual(now);
    expect(clampObservedAt("2026-11-01T12:00:00.000Z", now)).toEqual(now);
    expect(clampObservedAt("not a time", now)).toEqual(now);
  });
});
