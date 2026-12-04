import { describe, expect, test } from "bun:test";
import type { DeviceCheckReason, DeviceCheckStatus } from "@comp/core/compliance";
import { taskSourceLabel } from "./labels.ts";
import {
  activeDevices,
  canRemoveDevice,
  checkTally,
  deviceCheckRows,
  deviceState,
  isStale,
  ownPerson,
  pairingChallenge,
  pairingError,
  personDevices,
  taskDeviceId,
} from "./device-rules.ts";
import type { Device } from "./rows.ts";

const NOW = new Date("2026-12-10T12:00:00Z");

const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

const device = (overrides: Partial<Device> = {}): Device => ({
  id: "dev_1",
  workspace_id: "ws",
  person_id: "psn_ada",
  device_key: "HW-UUID-1",
  name: "Ada's MacBook Pro",
  hostname: "adas-mbp.local",
  platform: "macos",
  os_version: "15.4",
  hardware_model: "MacBookPro18,3",
  serial_number: "C02XYZ",
  agent_version: "1.0.0",
  status: "pass",
  checks: {},
  last_run_id: null,
  last_check_in_at: "2026-12-10T11:00:00Z",
  token_issued_at: "2026-12-01T00:00:00Z",
  previous_token_expires_at: null,
  removed_at: null,
  removed_by_id: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-10T11:00:00Z",
  ...overrides,
});

const result = (status: DeviceCheckStatus, reason: DeviceCheckReason | null = null) => ({
  status,
  reason,
  observed_at: "2026-12-10T11:00:00Z",
});

describe("device state", () => {
  test("a device is stale 7 days after its newest check-in, never before", () => {
    expect(isStale(device({ last_check_in_at: "2026-12-03T12:00:01Z" }), NOW)).toBe(false);
    expect(isStale(device({ last_check_in_at: "2026-12-03T12:00:00Z" }), NOW)).toBe(true);
  });

  test("a device that never checked in is waiting, not stale; a removed one is never stale", () => {
    expect(
      isStale(device({ last_check_in_at: null, created_at: "2026-01-01T00:00:00Z" }), NOW),
    ).toBe(false);
    expect(
      isStale(
        device({ last_check_in_at: "2026-01-01T00:00:00Z", removed_at: "2026-02-01T00:00:00Z" }),
        NOW,
      ),
    ).toBe(false);
  });

  test("removed wins over stale, stale over the checks' status", () => {
    expect(deviceState(device({ removed_at: "2026-12-09T00:00:00Z" }), NOW)).toBe("removed");
    expect(deviceState(device({ last_check_in_at: "2026-11-01T00:00:00Z" }), NOW)).toBe("stale");
    expect(deviceState(device({ status: "fail" }), NOW)).toBe("fail");
    expect(deviceState(device({ status: "pass" }), NOW)).toBe("pass");
    expect(deviceState(device({ status: "unknown", last_check_in_at: null }), NOW)).toBe("unknown");
  });
});

describe("device checks", () => {
  test("lists each check the device holds in catalog order, leaving out kinds never asked for", () => {
    const rows = deviceCheckRows(
      device({
        checks: {
          os_up_to_date: result("pass"),
          firewall: result("fail", "disabled"),
          disk_encryption: result("pass", "enabled"),
        },
      }),
    );

    expect(rows.map((row) => row.kind)).toEqual(["disk_encryption", "firewall", "os_up_to_date"]);
    expect(rows[1]).toEqual({
      kind: "firewall",
      status: "fail",
      reason: "disabled",
      observed_at: "2026-12-10T11:00:00Z",
    });
  });

  test("tallies the checks that passed of all of them", () => {
    expect(
      checkTally(
        device({
          checks: {
            disk_encryption: result("fail", "disabled"),
            screen_lock: result("pass"),
            antivirus: result("unknown", "permission_denied"),
          },
        }),
      ),
    ).toEqual({ passed: 1, all: 3 });
    expect(checkTally(device())).toEqual({ passed: 0, all: 0 });
  });
});

describe("devices of a person", () => {
  const devices = [
    device({ id: "dev_old", last_check_in_at: "2026-12-01T00:00:00Z" }),
    device({ id: "dev_gone", removed_at: "2026-12-09T00:00:00Z" }),
    device({ id: "dev_new", last_check_in_at: "2026-12-10T11:00:00Z" }),
    device({ id: "dev_other", person_id: "psn_bo" }),
  ];

  test("enrolled devices first, newest check-in first, then removed ones", () => {
    expect(personDevices(devices, "psn_ada").map((row) => row.id)).toEqual([
      "dev_new",
      "dev_old",
      "dev_gone",
    ]);
  });

  test("the fleet leaves removed devices out", () => {
    expect(activeDevices(devices).map((row) => row.id)).not.toContain("dev_gone");
  });

  test("the viewer's own person is the one their account is linked to", () => {
    const people = [
      { id: "psn_ada", user_id: "usr_ada", archived_at: null },
      { id: "psn_old", user_id: "usr_bo", archived_at: "2026-01-01T00:00:00Z" },
    ];

    expect(ownPerson(people, "usr_ada")?.id).toBe("psn_ada");
    expect(ownPerson(people, "usr_bo")).toBeUndefined();
  });

  test("the device's person, owners and admins remove an enrolled device", () => {
    const enrolled = device();

    expect(canRemoveDevice({ device: enrolled, viewer: { id: "psn_ada" }, manager: false })).toBe(
      true,
    );
    expect(canRemoveDevice({ device: enrolled, viewer: { id: "psn_bo" }, manager: false })).toBe(
      false,
    );
    expect(canRemoveDevice({ device: enrolled, viewer: undefined, manager: true })).toBe(true);
    expect(
      canRemoveDevice({
        device: device({ removed_at: "2026-12-09T00:00:00Z" }),
        viewer: { id: "psn_ada" },
        manager: true,
      }),
    ).toBe(false);
  });
});

describe("device tasks", () => {
  test("names the device of the Device check and Device return rules' tasks", () => {
    expect(taskDeviceId("device:dev_1:disk_encryption")).toBe("dev_1");
    expect(taskDeviceId("device_return:dev_1")).toBe("dev_1");
    expect(taskDeviceId("signal:device:ws:firewall")).toBeNull();
    expect(taskDeviceId(null)).toBeNull();
  });

  test("their source is Devices", () => {
    expect(taskSourceLabel("hub:tasks", "device:dev_1:firewall")).toBe("Devices");
    expect(taskSourceLabel("hub:tasks", "device_return:dev_1")).toBe("Devices");
  });
});

describe("enrolment", () => {
  test("a pasted pairing code is the agent's PKCE challenge, spaces ignored", () => {
    expect(pairingChallenge(` ${CHALLENGE.slice(0, 20)} ${CHALLENGE.slice(20)}\n`)).toBe(CHALLENGE);
    expect(pairingChallenge("de1_not-a-challenge")).toBeNull();
    expect(pairingChallenge(`${CHALLENGE}x`)).toBeNull();
    expect(pairingError(" ")).toBe("Paste the pairing code the agent shows.");
    expect(pairingError("nope")).toStartWith("That isn't a pairing code.");
    expect(pairingError(CHALLENGE)).toBeUndefined();
  });
});
