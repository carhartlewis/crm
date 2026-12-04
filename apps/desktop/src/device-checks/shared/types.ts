import {
  DEVICE_CHECK_KINDS,
  type DeviceAgentReason,
  type DeviceCheckKind,
  type DeviceCheckStatus,
  type DevicePlatform,
} from "@comp/core/compliance";

/**
 * The device checks' local types. A check has three outcomes and carries no `passed` boolean;
 * only the wire shape (`@comp/core/api`) speaks snake_case. Every field that leaves the process is
 * named in `reporter.ts` and `enrolment.ts`; nothing is spread, so a new local field can never
 * reach the API by accident.
 */

export type { DevicePlatform };

export type DeviceCheckType = DeviceCheckKind;

export const DEVICE_CHECK_TYPES = DEVICE_CHECK_KINDS;

/** What a check concluded. `fail` is only ever a measured failure. */
export type CheckStatus = DeviceCheckStatus;

/** Why a check produced its status, as the check-in API accepts it. */
export type CheckReason = DeviceAgentReason;

/** What the check measured, kept for the dashboard and for audit. */
export interface CheckEvidence {
  /** The command that produced this evidence, at most 100 characters. */
  command: string;
  /** The exit code, or null when the process never exited (timeout, spawn failure). */
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}

/** One check's local result. Mapped to the wire by the reporter, never sent as-is. */
export interface CheckResult {
  checkType: DeviceCheckType;
  status: CheckStatus;
  reason?: CheckReason;
  evidence: CheckEvidence;
  /** ISO 8601 UTC. */
  observedAt: string;
}

/** The device's identity and facts, as enrolment describes them. */
export interface DeviceInfo {
  name: string;
  hostname: string;
  platform: DevicePlatform;
  osVersion: string;
  hardwareModel?: string;
  serialNumber?: string;
  /** `IOPlatformUUID` on macOS. Null when it could not be read; enrolment then refuses. */
  hardwareUuid: string | null;
}

/** A member signed in to a workspace in the app's window: whose device token to use. */
export interface DeviceAccount {
  readonly userId: string;
  readonly workspaceId: string;
}

/** What the app keeps per member and workspace after enrolment, encrypted by the OS keystore. */
export interface StoredDevice {
  readonly deviceId: string;
  /** The `da1_` token; never written in clear. */
  readonly token: string;
  /** The checks the API expects from this device, from enrolment or the last check-in. */
  readonly expectedChecks: readonly DeviceCheckType[];
}
