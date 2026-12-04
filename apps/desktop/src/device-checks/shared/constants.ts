import { DEVICE_CHECK_IN_SECONDS } from "@comp/core/compliance";

/** Fixed numbers and paths the device checks run on. */

/** Every request to the API gives up after this long, so one hung request cannot stop the checks. */
export const REQUEST_TIMEOUT_MS = 30_000;

/** The API rejects longer evidence. */
export const EVIDENCE_STDOUT_LIMIT = 2000;

export const EVIDENCE_STDERR_LIMIT = 1000;

export const EVIDENCE_COMMAND_LIMIT = 100;

/** The interval when the API does not say how long to wait, or after retries run out. */
export const NEXT_CHECK_IN_FALLBACK_SECONDS = DEVICE_CHECK_IN_SECONDS;

/** Bounds on the server's interval, so a broken answer cannot make the checks spin or sleep for days. */
export const NEXT_CHECK_IN_MIN_SECONDS = 60;

export const NEXT_CHECK_IN_MAX_SECONDS = 24 * 3600;

/** After a network failure or a 5xx, the same check-in is retried after these delays. */
export const CHECK_IN_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;

/** The checks' API routes (`DeviceAgentApi`). */
export const API_ROUTES = {
  ENROL: "/api/device-agent/enrolments",
  CHECK_INS: "/api/device-agent/check-ins",
  /** `/:id`: a scheduled capture's result (ADR 0058). */
  CAPTURE_JOBS: "/api/device-agent/capture-jobs",
} as const;

/** The first check waits this long after the app starts or a member signs in. */
export const FIRST_CHECK_DELAY_MS = 15_000;

/** A member's window is asked for a new enrolment code at most this often. */
export const ENROLMENT_REQUEST_INTERVAL_MS = 10 * 60_000;

/**
 * The GNOME screen-lock pane, as a Linux check declares it. Linux has no settings URL scheme, so
 * this value is a hint rather than a link: the app opens GNOME's own settings app at the panel
 * that holds Screen Lock.
 */
export const GNOME_SCREEN_LOCK_HINT = "settings://org.gnome.Settings/screen-lock";

/**
 * The FileVault pane in System Settings. The first URL is the macOS 13+ preferences extension;
 * older releases use the second.
 */
export const FILEVAULT_SETTINGS_URLS = [
  "x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?FileVault",
  "x-apple.systempreferences:com.apple.preference.security?FileVault",
] as const;

/** The Firewall pane in System Settings. */
export const MAC_FIREWALL_SETTINGS_URLS = [
  "x-apple.systempreferences:com.apple.Network-Settings.extension?Firewall",
  "x-apple.systempreferences:com.apple.preference.security?Firewall",
] as const;
