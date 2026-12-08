/**
 * Contract between the Electron preload script and the renderer. Client-safe: types and
 * constants only. The preload exposes `window.compDesktop`; it is absent in a normal browser.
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

/** One tab of a chat's native browser, as main lists it (ADR 0049). */
export interface NativeTab {
  readonly id: string;
  readonly url: string;
  readonly title: string;
  /** The tab the agent last acted in. */
  readonly agent: boolean;
}

/** A chat's native browser: its partition and its tabs, in the order they opened. */
export interface NativeChat {
  readonly partition: string;
  readonly tabs: readonly NativeTab[];
  /** The person's browser cookies were imported into this partition since the app started. */
  readonly cookiesImported: boolean;
}

/** A chat key main accepts: `<chatId>:<sessionId>`. */
export const NATIVE_CHAT_KEY = /^[A-Za-z0-9_-]{1,128}:[A-Za-z0-9_-]{1,128}$/;

/** A tab id main gives a native browser's tab. */
export const NATIVE_TAB_ID = /^[A-F0-9]{32}$/;

/**
 * A still of a tab's page that the web app shows over its webview while a screenshot lays the
 * page out at desktop width (ADR 0065), so the person never sees it reflow. Main sends `start`
 * with a JPEG data URL taken before the layout changes, waits briefly for `held(token)`, and
 * sends `end` with the same token once the page is back at the pane's size.
 */
export type NativeHold =
  | {
      readonly chat: string;
      readonly tab: string;
      readonly phase: "start";
      readonly token: string;
      /** The page as it showed, as `data:image/jpeg;base64,…`. */
      readonly image: string;
    }
  | {
      readonly chat: string;
      readonly tab: string;
      readonly phase: "end";
      readonly token: string;
    };

/**
 * A chat's native browser (ADR 0049). Main owns the tab list: the agent (over CDP) and the person
 * (through this bridge) open and close tabs there, and the web app mounts one `<webview>` per tab
 * and registers it. `chat` is `<chatId>:<sessionId>`.
 */
export interface NativeBrowserBridge {
  /** Calls `listener` with a chat's browser whenever it changes; returns the unsubscribe. */
  onChat(listener: (chat: string, state: NativeChat | null) => void): () => void;
  /** Every chat's browser now, for a window that just loaded. */
  chats(): Promise<Record<string, NativeChat>>;
  openTab(chat: string, url: string): Promise<string>;
  closeTab(chat: string, tab: string): Promise<void>;
  /** The tab's webview attached; main may drive it. */
  registerTab(chat: string, tab: string, webContentsId: number): Promise<void>;
  /** Removes a partition's cookies (Clear cookies in Browser options). */
  clearCookies(partition: string): Promise<void>;
  /**
   * Saves the chat browser's sign-in on `site` for scheduled captures (ADR 0058): main reads the
   * partition's cookies for that site and sends them to the API with the single-use `code` the
   * window got (`POST /api/browser-signins/codes`). `tab` is the tab whose page it was. No
   * cookie reaches the renderer. Absent in builds before it was added.
   */
  readonly saveSignin?: (
    chat: string,
    tab: string,
    code: string,
    site: string,
  ) => Promise<{ readonly id: string; readonly txid: number }>;
  /**
   * Calls `listener` with each hold main starts or ends on a tab (ADR 0065); returns the
   * unsubscribe. Absent in builds before it was added.
   */
  readonly onHold?: (listener: (hold: NativeHold) => void) => () => void;
  /** Tells main the hold's still is showing, so the screenshot may change the layout. */
  readonly held?: (token: string) => Promise<void>;
  /**
   * A still of a tab's page as it shows now, as a JPEG data URL, for the web app to show over the
   * webview before an evidence capture expands the page (ADR 0065). Null when main has none, such
   * as when the window is hidden or minimised.
   */
  readonly freeze?: (chat: string, tab: string) => Promise<string | null>;
}

/** A chat's key in the native browser bridge. */
export const nativeChatKey = (chatId: string, sessionId: string) => `${chatId}:${sessionId}`;

/**
 * The webview partition of a member's chat browsers in a workspace (ADR 0049): sign-ins carry
 * across that member's chats there, and nowhere else. A name, not a secret.
 */
export function browserPartition(userId: string, workspaceId: string) {
  const text = `${userId}:${workspaceId}`;
  let first = 0x811c9dc5;
  let second = 0x01000193;

  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193) >>> 0;
    second = Math.imul(second ^ code, 0x811c9dc5) >>> 0;
  }

  return `persist:comp-browser-${first.toString(16).padStart(8, "0")}${second.toString(16).padStart(8, "0")}`;
}

/** The format main accepts for a browser partition. */
export const BROWSER_PARTITION = /^persist:comp-browser-[a-f0-9]{16}$/;

/** Who is signed in in the desktop window, for device checks (ADR 0056). */
export interface DeviceChecksAccount {
  readonly userId: string;
  readonly workspaceId: string;
}

/**
 * Where this computer's device checks stand, as main reports them (ADR 0056):
 * - `off`: this build runs none (a dev build started with `COMP_DEVICE_CHECKS=0`).
 * - `signed-out`: no member and workspace in the window yet.
 * - `unavailable`: they can't run here; `message` says why (no hardware id).
 * - `enrolling`: main is adding this computer for the member and workspace.
 * - `enrolled`: it has a device token and checks in while the app is open; `message` says why
 *   the token is not kept (no keystore), so the computer enrols again next launch.
 */
export type DeviceChecksStatus = "off" | "signed-out" | "unavailable" | "enrolling" | "enrolled";

export const DEVICE_CHECKS_STATUSES: readonly DeviceChecksStatus[] = [
  "off",
  "signed-out",
  "unavailable",
  "enrolling",
  "enrolled",
];

export interface DeviceChecksState {
  readonly status: DeviceChecksStatus;
  /** The member and workspace the state is for; null when off or signed out. */
  readonly account: DeviceChecksAccount | null;
  /** Epoch milliseconds of the last check-in the API took since the app started. */
  readonly checkedInAt: number | null;
  /** Why checks are off or unavailable, or why an enrolled token isn't kept, for the person. */
  readonly message: string | null;
}

/**
 * Device checks in the desktop app (ADR 0056). The window says who is signed in; when this
 * computer has no device token for that member and workspace, main asks for an enrolment code
 * bound to a PKCE challenge. The window gets it with its session (`POST /api/devices/enrolments`)
 * and hands it back. The verifier and the token never leave main.
 */
export interface DeviceChecksBridge {
  /** The signed-in member and workspace, or null when signed out or without a workspace. */
  setAccount(account: DeviceChecksAccount | null): void;
  /** Calls `listener` with each challenge main needs a code for; returns the unsubscribe. */
  onCodeRequest(listener: (challenge: string) => void): () => void;
  /** Hands main the one-time code the API gave for `challenge`. */
  enrol(challenge: string, code: string): Promise<void>;
  /** This computer's device checks now; absent in builds before it was added. */
  readonly state?: () => Promise<DeviceChecksState>;
  /** Calls `listener` with every later state; returns the unsubscribe. Absent in older builds. */
  readonly onState?: (listener: (state: DeviceChecksState) => void) => () => void;
}

/**
 * Where people download the desktop app: the repository's latest release, which only the desktop
 * app's stable releases are marked as (ADR 0051).
 */
export const DESKTOP_DOWNLOAD_URL = "https://github.com/carhartlewis/crm/releases/latest";

/**
 * Sign-ins a scheduled capture waits for (ADR 0061). Main shows a native notification when the
 * app finds that one needs its person; a click opens the window and asks the page to start the
 * sign-in chat.
 */
export interface DesktopSigninsBridge {
  /** The sign-in the person clicked a notification for, once; null when there is none. */
  take(): Promise<string | null>;
  /** Calls `listener` when the person clicks such a notification; returns the unsubscribe. */
  onRequest(listener: () => void): () => void;
}

export interface DesktopBridge {
  readonly platform: "darwin" | "win32" | "linux";
  /** Native sign-in notifications. Absent in builds before ADR 0061. */
  readonly signins?: DesktopSigninsBridge;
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
  /**
   * Starts the chat browser relay through this device before a desktop turn is sent. With the
   * member's `partition`, a desktop with `nativeBrowser` shows the chat's browser natively.
   */
  startBrowserRelay(chatId: string, sessionId: string, partition?: string): Promise<void>;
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
    /** A native browser's partition: the cookies go there instead of the sandbox browser. */
    partition?: string,
  ): Promise<{ readonly browser: string; readonly count: number }>;
  /** A chat browser shown natively; absent in builds without it (ADR 0049). */
  readonly nativeBrowser?: NativeBrowserBridge;
  /** Device checks; absent in builds without them (ADR 0056). */
  readonly deviceChecks?: DeviceChecksBridge;
}

export const DESKTOP_BRIDGE_KEY = "compDesktop";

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
  nativeChat: "browser:native:chat",
  nativeChats: "browser:native:chats",
  nativeOpenTab: "browser:native:open",
  nativeCloseTab: "browser:native:close",
  nativeRegisterTab: "browser:native:register",
  nativeClearCookies: "browser:native:clear-cookies",
  nativeSaveSignin: "browser:native:save-signin",
  nativeHold: "browser:native:hold",
  nativeHeld: "browser:native:held",
  nativeFreeze: "browser:native:freeze",
  deviceChecksAccount: "device-checks:account",
  deviceChecksCodeRequest: "device-checks:code-request",
  deviceChecksEnrol: "device-checks:enrol",
  deviceChecksState: "device-checks:state",
  deviceChecksStateChanged: "device-checks:state-changed",
  signinRequested: "browser-signins:requested",
  takeSigninRequest: "browser-signins:take",
} as const;

/** The preload bridge in the Electron app, `undefined` in a normal browser. */
export function desktopBridge(): DesktopBridge | undefined {
  return window.compDesktop;
}

declare global {
  interface Window {
    readonly compDesktop?: DesktopBridge;
  }
}
