import { describe, expect, test } from "bun:test";
import { DEDUPE_KEYS } from "@comp/core/events";
import { DEVICE_CLOCK_ROWS, type DeviceClockRow, deviceStaleEvents } from "./clock.ts";

const lastCheckInAt = new Date("2026-11-26T09:00:00.000Z");

const row: DeviceClockRow = {
  kind: "device_last_check_in",
  id: "dev_0123456789ABCDEFGHIJKLMN",
  workspaceId: "ws_1",
  at: lastCheckInAt,
};

const at = (iso: string) => new Date(iso);

describe("device.stale from the clock (8.9)", () => {
  test("7 days after the newest check-in, the device is stale", () => {
    expect(
      deviceStaleEvents(row, at("2026-12-03T08:55:00.000Z"), at("2026-12-03T09:00:00.000Z")),
    ).toEqual([
      {
        workspaceId: "ws_1",
        type: "device.stale",
        subjectId: row.id,
        payload: {},
        dedupeKey: DEDUPE_KEYS.stale(row.id, lastCheckInAt),
      },
    ]);
  });

  test("before 7 days, or in a later window, nothing", () => {
    expect(
      deviceStaleEvents(row, at("2026-12-03T08:50:00.000Z"), at("2026-12-03T08:55:00.000Z")),
    ).toEqual([]);
    expect(
      deviceStaleEvents(row, at("2026-12-03T09:00:00.000Z"), at("2026-12-03T09:05:00.000Z")),
    ).toEqual([]);
  });

  test("a window read twice records the same dedupe key: one event per check-in", () => {
    const window = [at("2026-12-03T08:00:00.000Z"), at("2026-12-03T09:00:00.000Z")] as const;
    const first = deviceStaleEvents(row, ...window);
    const again = deviceStaleEvents(row, ...window);

    expect(first.map((event) => event.dedupeKey)).toEqual(again.map((event) => event.dedupeKey));
    expect(first[0]?.dedupeKey).toBe(`stale:${row.id}:2026-11-26T09:00:00.000Z`);
  });

  test("the query reads devices that are not removed through the partial index", () => {
    expect(DEVICE_CLOCK_ROWS).toContain("removed_at IS NULL AND last_check_in_at IS NOT NULL");
    expect(DEVICE_CLOCK_ROWS).toContain("interval '7 days'");
  });

  test("a device that never checked in counts from its enrolment", () => {
    expect(DEVICE_CLOCK_ROWS).toContain("removed_at IS NULL AND last_check_in_at IS NULL");
    expect(DEVICE_CLOCK_ROWS).toContain("created_at AS at");
  });
});
