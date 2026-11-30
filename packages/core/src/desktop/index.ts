/**
 * Contract between the Electron preload script and the renderer. Client-safe: types and
 * constants only. The preload exposes `window.crmDesktop`; it is absent in a normal browser.
 */
export interface DesktopHandoff {
  readonly code: string;
  readonly verifier: string;
}

export interface DesktopBridge {
  readonly platform: "darwin" | "win32" | "linux";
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
}

export const DESKTOP_BRIDGE_KEY = "crmDesktop";

export const DESKTOP_IPC = {
  signInWithGoogle: "auth:google",
  prepareSlack: "slack:prepare",
  authorizeSlack: "slack:authorize",
  haptic: "haptics:perform",
  startBrowserRelay: "browser:relay:start",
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
