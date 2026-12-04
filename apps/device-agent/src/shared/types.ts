import {
  DEVICE_CHECK_KINDS,
  type DeviceAgentReason,
  type DeviceCheckKind,
  type DeviceCheckStatus,
  type DevicePlatform,
} from "@comp/core/compliance";

/**
 * The agent's local types. A check has three outcomes and carries no `passed` boolean; only the
 * wire shape (`@comp/core/api`) speaks snake_case. Every field that leaves the process is named
 * in `main/reporter.ts` and `main/enrol.ts`; nothing is spread, so a new local field can never
 * reach the API by accident.
 */

export type { DevicePlatform };

export type DeviceCheckType = DeviceCheckKind;

export const DEVICE_CHECK_TYPES = DEVICE_CHECK_KINDS;

export function isDeviceCheckType(value: string): value is DeviceCheckType {
  return DEVICE_CHECK_TYPES.some((type) => type === value);
}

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

/** Everything the agent keeps after enrolment. The token lives in the OS keystore, not here. */
export interface StoredEnrolment {
  deviceId: string;
  workspaceName: string;
  personName: string;
  /** The checks the API expects from this device, from enrolment or the last check-in. */
  expectedChecks: DeviceCheckType[];
}

/** How the most recent check-in went. Delivery only, never a compliance verdict. */
export interface CheckInStatus {
  attemptedAt: string;
  delivered: boolean;
  /** The API's status when it answered; absent when the request never reached it. */
  httpStatus?: number;
  /** A short sentence for the window. Never contains a token. */
  message?: string;
}

/** The setting a failing check needs opened, as the window's fix button shows it. */
export interface CheckFix {
  label: string;
  sentence: string;
}

/** One check as the window and the tray show it, described in the main process. */
export interface CheckView {
  type: DeviceCheckType;
  label: string;
  status: CheckStatus;
  /** The short right-hand column, such as "On", "Off" or "Unknown". */
  value: string;
  sentence: string;
  /** Why it matters and the button that opens the setting; null unless the check fails. */
  fix: CheckFix | null;
}

/** The screens the window can show. `browser` is an enrolment waiting in the browser. */
export type AgentScreen = "sign_in" | "browser" | "status";

/** Everything the status window renders, pushed from main. */
export interface AgentSnapshot {
  agentVersion: string;
  deviceName: string;
  screen: AgentScreen;
  signedIn: boolean;
  workspaceName: string | null;
  personName: string | null;
  /** The API's verdict after a delivered check-in, else the local one; signed out without a token. */
  status: CheckStatus | "signed_out";
  checks: CheckView[];
  checkIn: CheckInStatus | null;
  isChecking: boolean;
  /** When the last cycle that produced results measured this device; ISO 8601. */
  lastCheckedAt: string | null;
  /** A sentence about the last enrolment attempt. */
  signInMessage: string | null;
}

/**
 * The renderer's only door to the main process, implemented by the preload. No call carries a
 * payload the renderer could point elsewhere: a fix is a check type from the compiled list.
 */
export interface DeviceAgentBridge {
  getSnapshot: () => Promise<AgentSnapshot>;
  runChecksNow: () => Promise<void>;
  signIn: () => Promise<void>;
  cancelSignIn: () => Promise<void>;
  /** Opens the setting a failing check needs, by its type. */
  openFix: (type: DeviceCheckType) => Promise<void>;
  onSnapshot: (callback: (snapshot: AgentSnapshot) => void) => () => void;
}

/** IPC channel names between main and the renderer. */
export const IPC_CHANNELS = {
  GET_SNAPSHOT: "agent:get-snapshot",
  SNAPSHOT_CHANGED: "agent:snapshot-changed",
  RUN_CHECKS_NOW: "agent:run-checks-now",
  SIGN_IN: "agent:sign-in",
  CANCEL_SIGN_IN: "agent:cancel-sign-in",
  OPEN_FIX: "agent:open-fix",
} as const;
