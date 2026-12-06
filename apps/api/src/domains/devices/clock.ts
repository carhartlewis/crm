import { DEVICE_STALE_DAYS } from "@comp/core/compliance";
import { DEDUPE_KEYS } from "@comp/core/events";
import type { HubRecordInput } from "../hub/hub-store.ts";

/**
 * The device adapter's clock column (spec 8.9, 9.6): `device.last_check_in_at` plus 7 days
 * records `device.stale`, once per newest check-in (`stale:<deviceId>:<lastCheckInAt>`). A device
 * that never checked in counts from its enrolment (`created_at`), so it goes stale too. The clock
 * adds `DEVICE_CLOCK_ROWS` to its `UNION ALL` and plans each row with `deviceStaleEvents`.
 */

const DAY_MS = 86_400_000;

/** The clock row of a device that is not removed. */
export interface DeviceClockRow {
  readonly kind: "device_last_check_in";
  readonly id: string;
  readonly workspaceId: string;
  /** `last_check_in_at`, or `created_at` before the first check-in. */
  readonly at: Date;
}

/**
 * The rows whose stale moment is in `($1, $2]`: a check-in in `($1 - 7 days, $2 - 7 days]`
 * through the `device_last_check_in` partial index, or, for a device that never checked in, an
 * enrolment in that range (a few rows, read without an index). Same columns as the clock's other
 * rows.
 */
export const DEVICE_CLOCK_ROWS = `
  SELECT 'device_last_check_in' AS kind, id, workspace_id, last_check_in_at AS at, NULL AS extra
    FROM device
   WHERE removed_at IS NULL AND last_check_in_at IS NOT NULL
     AND last_check_in_at > $1::timestamptz - interval '${DEVICE_STALE_DAYS} days'
     AND last_check_in_at <= $2::timestamptz - interval '${DEVICE_STALE_DAYS} days'
  UNION ALL
  SELECT 'device_last_check_in' AS kind, id, workspace_id, created_at AS at, NULL AS extra
    FROM device
   WHERE removed_at IS NULL AND last_check_in_at IS NULL
     AND created_at > $1::timestamptz - interval '${DEVICE_STALE_DAYS} days'
     AND created_at <= $2::timestamptz - interval '${DEVICE_STALE_DAYS} days'`;

/** `device.stale` for a row whose stale moment is in `(from, to]`. */
export function deviceStaleEvents(row: DeviceClockRow, from: Date, to: Date): HubRecordInput[] {
  const moment = row.at.getTime() + DEVICE_STALE_DAYS * DAY_MS;

  if (moment <= from.getTime() || moment > to.getTime()) return [];

  return [
    {
      workspaceId: row.workspaceId,
      type: "device.stale",
      subjectId: row.id,
      payload: {},
      dedupeKey: DEDUPE_KEYS.stale(row.id, row.at),
    },
  ];
}
