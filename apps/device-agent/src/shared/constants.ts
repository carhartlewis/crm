/** Fixed numbers and paths the agent runs on. */

/** How long the browser has to finish enrolment before the callback server gives up. */
export const ENROLMENT_TIMEOUT_MS = 10 * 60 * 1000;

/** Every request to the API gives up after this long, so one hung request cannot stop the agent. */
export const REQUEST_TIMEOUT_MS = 30_000;

/** The API rejects longer evidence. */
export const EVIDENCE_STDOUT_LIMIT = 2000;

export const EVIDENCE_STDERR_LIMIT = 1000;

export const EVIDENCE_COMMAND_LIMIT = 100;

/** The interval when the API does not say how long to wait, or after retries run out. */
export const NEXT_CHECK_IN_FALLBACK_SECONDS = 3600;

/** Bounds on the server's interval, so a broken response cannot make the agent spin or sleep for days. */
export const NEXT_CHECK_IN_MIN_SECONDS = 60;

export const NEXT_CHECK_IN_MAX_SECONDS = 24 * 3600;

/** After a network failure or a 5xx, the same check-in is retried after these delays. */
export const CHECK_IN_RETRY_DELAYS_MS = [60_000, 5 * 60_000, 15 * 60_000] as const;

/** The agent's API routes (`DeviceAgentApi`). */
export const API_ROUTES = {
  ENROL: "/api/device-agent/enrolments",
  CHECK_INS: "/api/device-agent/check-ins",
  ME: "/api/device-agent/me",
} as const;

/** Where the agent opens the enrolment page, relative to the web app's origin. */
export const CONNECT_PATH = "/device-connect";

/**
 * The GNOME screen-lock pane, as a Linux check declares it. Linux has no settings URL scheme, so
 * this value is a hint rather than a link: the agent opens GNOME's own settings app at the panel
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
