/**
 * Contract between the Electron preload script and the renderer. Client-safe: types and
 * constants only. The preload exposes `window.crmDesktop`; it is absent in a normal browser.
 */
export interface DesktopHandoff {
  readonly code: string;
  readonly verifier: string;
}

/**
 * Where the desktop app's own update stands. The web app updates on deploy; this is the shell
 * around it, released from GitHub Releases (ADR 0046).
 */
export type DesktopUpdateStatus =
  /** Dev builds, unsupported platforms, or an app macOS can't replace (see `message`). */
  | "disabled"
  | "idle"
  | "checking"
  | "up-to-date"
  | "available"
  | "downloading"
  /** Ready: it installs on the next quit, or now through `installUpdate`. */
  | "downloaded"
  | "error";

/** Which releases the app follows (ADR 0051): Stable, or Nightly builds of main. */
export type DesktopUpdateTrack = "stable" | "nightly";

export const DESKTOP_UPDATE_TRACKS: readonly DesktopUpdateTrack[] = ["stable", "nightly"];

export interface DesktopUpdateState {
  readonly status: DesktopUpdateStatus;
  readonly track: DesktopUpdateTrack;
  readonly currentVersion: string;
  /** The version found or downloaded. */
  readonly version: string | null;
  /** 0–100 while downloading. */
  readonly percent: number | null;
  /** Epoch milliseconds of the last finished check. */
  readonly checkedAt: number | null;
  /** Why updates are off, or what went wrong, in words for the person. */
  readonly message: string | null;
}

export const DESKTOP_UPDATE_STATUSES: readonly DesktopUpdateStatus[] = [
  "disabled",
  "idle",
  "checking",
  "up-to-date",
  "available",
  "downloading",
  "downloaded",
  "error",
];

export interface DesktopBridge {
  readonly platform: "darwin" | "win32" | "linux";
  /** The desktop app's update state, current when it resolves. */
  updateState(): Promise<DesktopUpdateState>;
  /** Calls `listener` with every later state; returns the unsubscribe. */
  onUpdateState(listener: (state: DesktopUpdateState) => void): () => void;
  /** Checks now; a newer version downloads in the background. */
  checkForUpdates(): Promise<DesktopUpdateState>;
  /** Quits and installs a downloaded update. Does nothing until one is downloaded. */
  installUpdate(): void;
  /** Follows Stable or Nightly from now on, and checks that track at once. */
  setUpdateTrack(track: DesktopUpdateTrack): Promise<DesktopUpdateState>;
  /**
   * Runs Google sign-in in the system browser. Resolves with a single-use code and the PKCE
   * verifier; the renderer redeems both at `/api/auth/desktop/redeem` for its own session.
   */
  signInWithGoogle(): Promise<DesktopHandoff>;
  prepareSlack(): Promise<{ port: number; state: string }>;
  authorizeSlack(state: string, url: string): Promise<string>;
  /**
   * Trackpad haptic feedback (macOS alignment pattern), for moments like a reordered item
   * snapping into a new slot. Fire-and-forget; a no-op where the hardware can't do it.
   */
  haptic(): void;
  /** Starts the chat browser relay through this device before a desktop turn is sent. */
  startBrowserRelay(chatId: string, sessionId: string): Promise<void>;
  /**
   * The browser whose cookies can be imported (such as "Chrome") with the installed browsers'
   * own icons as data URLs, or null where none can.
   */
  browserCookieSource(): Promise<{
    readonly name: string;
    readonly icons: string[];
    /** macOS keeps the browser's data private until the person allows Full Disk Access. */
    readonly blocked: boolean;
  } | null>;
  /** Opens Privacy & Security → Full Disk Access in System Settings. */
  openPrivacySettings(): void;
  /** The sites that browser has cookies for, most cookies first. Nothing is decrypted. */
  browserCookieSites(): Promise<{ readonly site: string; readonly count: number }[]>;
  /**
   * Imports that browser's cookies for `sites` (every site when null) into a chat's shared
   * browser. Main reads and sends them; the renderer never sees a cookie value.
   */
  importBrowserCookies(
    chatId: string,
    sessionId: string,
    sites: readonly string[] | null,
  ): Promise<{ readonly browser: string; readonly count: number }>;
}

export const DESKTOP_BRIDGE_KEY = "crmDesktop";

export const DESKTOP_IPC = {
  signInWithGoogle: "auth:google",
  prepareSlack: "slack:prepare",
  authorizeSlack: "slack:authorize",
  haptic: "haptics:perform",
  startBrowserRelay: "browser:relay:start",
  browserCookieSource: "browser:cookies:source",
  browserCookieSites: "browser:cookies:sites",
  openPrivacySettings: "browser:cookies:privacy",
  importBrowserCookies: "browser:cookies:import",
  updateState: "updates:state",
  updateChanged: "updates:changed",
  checkForUpdates: "updates:check",
  installUpdate: "updates:install",
  setUpdateTrack: "updates:track",
} as const;

/** The preload bridge in the Electron app, `undefined` in a normal browser. */
export function desktopBridge(): DesktopBridge | undefined {
  return window.crmDesktop;
}

declare global {
  interface Window {
    readonly crmDesktop?: DesktopBridge;
  }
}
