import { NATIVE_CHAT_KEY, NATIVE_TAB_ID, type NativeHold } from "@comp/core/desktop";

/*
 * Holding the person's view of a tab still while a screenshot changes its layout (ADR 0065). Main
 * takes a still of the webview, the web app shows it over the webview, and the page reflows
 * underneath. Nothing here imports Electron or Effect: the preload bundles `isNativeHold`.
 */

/**
 * The longest a screenshot waits for the person's view to be held before it changes the layout
 * anyway: a still that comes later still covers the rest of the shot.
 */
export const NATIVE_HOLD_WAIT_MS = 150;

/** A hold's token, as main makes it. */
export const NATIVE_HOLD_TOKEN = /^[a-f0-9]{16}$/;

/** A still main sends: a JPEG data URL, nothing else. */
const JPEG_DATA_URL = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

export const isJpegDataUrl = (value: unknown): value is string =>
  String(value) === value && JPEG_DATA_URL.test(value);

/** Accepts only the exact shape main sends; anything else is a bug, not data to pass on. */
export function isNativeHold(value: unknown): value is NativeHold {
  if (
    !(
      value instanceof Object &&
      "chat" in value &&
      "tab" in value &&
      "phase" in value &&
      "token" in value &&
      String(value.chat) === value.chat &&
      String(value.tab) === value.tab &&
      String(value.token) === value.token &&
      NATIVE_CHAT_KEY.test(value.chat) &&
      NATIVE_TAB_ID.test(value.tab) &&
      NATIVE_HOLD_TOKEN.test(value.token)
    )
  )
    return false;

  if (value.phase === "end") return true;

  return value.phase === "start" && "image" in value && isJpegDataUrl(value.image);
}

/** A hold token the renderer acknowledged; anything else is refused. */
export function decodeHoldToken(value: string) {
  if (String(value) !== value || !NATIVE_HOLD_TOKEN.test(value))
    throw new Error("Not a hold of this window");

  return value;
}

/**
 * Holds in main. `hold(chat, tab)` takes a still of the tab, sends the web app a `start`, and
 * resolves once the web app says the still is showing or after `NATIVE_HOLD_WAIT_MS`. It resolves
 * with the release, which sends the `end`. A tab with no still (the window is hidden or
 * minimised, or the capture failed) is not held, and its release does nothing.
 */
export function createViewHolds(options: {
  /** A still of the tab's page as a JPEG data URL, or null when there is none to show. */
  capture(chat: string, tab: string): Promise<string | null>;
  send(hold: NativeHold): void;
  newToken(): string;
  setTimer?: (run: () => void, ms: number) => void;
}) {
  const setTimer = options.setTimer ?? setTimeout;
  const waiting = new Map<string, () => void>();

  async function hold(chat: string, tab: string): Promise<() => void> {
    const image = await options.capture(chat, tab).catch(() => null);

    if (!image) return () => undefined;

    const token = options.newToken();

    const shown = new Promise<void>((resolve) => {
      waiting.set(token, resolve);
      setTimer(resolve, NATIVE_HOLD_WAIT_MS);
    });

    options.send({ chat, tab, phase: "start", token, image });
    await shown;
    waiting.delete(token);

    let released = false;

    return () => {
      if (released) return;

      released = true;
      options.send({ chat, tab, phase: "end", token });
    };
  }

  return {
    hold,
    /** The web app shows the hold's still. */
    held(token: string) {
      waiting.get(token)?.();
    },
  };
}
