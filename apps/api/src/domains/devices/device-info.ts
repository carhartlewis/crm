import type { DeviceInfo } from "@comp/core/api";
import {
  DEVICE_CHECK_KINDS,
  DEVICE_CHECK_STATUSES,
  DEVICE_PLATFORMS,
  DeviceChecks,
  type DeviceCheckStatus,
  type DevicePlatform,
  isOneOf,
} from "@comp/core/compliance";
import { Option, Schema } from "effect";
import type { DeviceRow } from "./device-rows-pg.ts";
import type { StoredCheck } from "./verdict.ts";

/** How a device row reads back to members and to its agent (spec 9.6), and what a check-in stores. */

const decodeChecks = Schema.decodeUnknownOption(DeviceChecks);

/** A row's stored checks, or none when they are not the documented shape. */
const checksOf = (row: DeviceRow): DeviceChecks =>
  Option.getOrElse(decodeChecks(row.checks), (): DeviceChecks => ({}));

export const statusOf = (value: string): DeviceCheckStatus =>
  isOneOf(DEVICE_CHECK_STATUSES, value) ? value : "unknown";

export const platformOf = (value: string): DevicePlatform =>
  isOneOf(DEVICE_PLATFORMS, value) ? value : "linux";

const isoOrNull = (date: Date | null) => (date ? date.toISOString() : null);

/** A device row as the API and the shape show it, without its token hashes and details. */
export function deviceInfo(row: DeviceRow): DeviceInfo {
  return {
    id: row.id,
    workspace_id: row.workspaceId,
    person_id: row.personId,
    device_key: row.deviceKey,
    name: row.name,
    hostname: row.hostname,
    platform: platformOf(row.platform),
    os_version: row.osVersion,
    hardware_model: row.hardwareModel,
    serial_number: row.serialNumber,
    agent_version: row.agentVersion,
    status: statusOf(row.status),
    checks: checksOf(row),
    last_run_id: row.lastRunId,
    last_check_in_at: isoOrNull(row.lastCheckInAt),
    token_issued_at: isoOrNull(row.tokenIssuedAt),
    previous_token_expires_at: isoOrNull(row.previousTokenExpiresAt),
    removed_at: isoOrNull(row.removedAt),
    removed_by_id: row.removedById,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/** The stored checks as the agent sees them back, in the order of `DEVICE_CHECK_KINDS`. */
export function outcomesOf(row: DeviceRow) {
  const checks = checksOf(row);

  return DEVICE_CHECK_KINDS.flatMap((kind) => {
    const check = checks[kind];

    return check ? [{ kind, ...check }] : [];
  });
}

/** `device.checks` and `device.check_details` from one check-in's verdict. */
export function storedJson(checks: readonly StoredCheck[]) {
  const results: Record<string, { status: string; reason: string | null; observed_at: string }> =
    {};

  const details: Record<string, { command: string | null; output: string | null }> = {};

  for (const check of checks) {
    results[check.kind] = {
      status: check.status,
      reason: check.reason,
      observed_at: check.observedAt.toISOString(),
    };
    details[check.kind] = { command: check.command, output: check.output };
  }

  return { results, details };
}

/** A person check's status from its device's: passed while it passes, failed while one fails. */
export const personCheckStatus = (status: DeviceCheckStatus) =>
  status === "pass" ? "passed" : status === "fail" ? "failed" : "pending";

/** `person_check.decided` for a device check whose status changed. */
export const decided = (
  check: { readonly id: string },
  status: "pending" | "passed" | "failed" | "expired",
) => ({
  type: "person_check.decided" as const,
  subjectId: check.id,
  payload: { kind: "device" as const, status },
});
