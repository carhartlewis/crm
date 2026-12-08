import type { NativeHold } from "@comp/core/desktop";
import { expect, test } from "bun:test";
import { createViewHolds, decodeHoldToken, isJpegDataUrl, isNativeHold } from "./hold.ts";

const chat = "chat_1:session_1";
const tab = "0123456789ABCDEF0123456789ABCDEF";
const token = "0123456789abcdef";
const image = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";

test("the preload passes on a hold's start and end exactly as main sends them", () => {
  expect(isNativeHold({ chat, tab, phase: "start", token, image })).toBe(true);
  expect(isNativeHold({ chat, tab, phase: "end", token })).toBe(true);
});

test("the preload drops a hold without a chat or a tab, or with another chat key or tab id", () => {
  expect(isNativeHold({ tab, phase: "end", token })).toBe(false);
  expect(isNativeHold({ chat, phase: "end", token })).toBe(false);
  expect(isNativeHold({ chat: "chat_1", tab, phase: "end", token })).toBe(false);
  expect(isNativeHold({ chat, tab: "tab-1", phase: "end", token })).toBe(false);
  expect(isNativeHold({ chat, tab, phase: "end", token: 7 })).toBe(false);
  expect(isNativeHold(null)).toBe(false);
});

test("the preload drops a hold with an unknown phase", () => {
  expect(isNativeHold({ chat, tab, phase: "pause", token, image })).toBe(false);
  expect(isNativeHold({ chat, tab, token, image })).toBe(false);
});

test("the preload drops a start whose still is not a JPEG data URL", () => {
  expect(isNativeHold({ chat, tab, phase: "start", token })).toBe(false);
  expect(
    isNativeHold({ chat, tab, phase: "start", token, image: "data:image/png;base64,iVBOR" }),
  ).toBe(false);
  expect(isNativeHold({ chat, tab, phase: "start", token, image: "https://a.example/x.jpg" })).toBe(
    false,
  );
  expect(
    isNativeHold({ chat, tab, phase: "start", token, image: 'data:image/jpeg;base64,"><script>' }),
  ).toBe(false);
  expect(isJpegDataUrl(image)).toBe(true);
});

test("main refuses an acknowledgement that is not a hold token", () => {
  expect(decodeHoldToken(token)).toBe(token);
  expect(() => decodeHoldToken("../../etc")).toThrow("Not a hold of this window");
  expect(() => decodeHoldToken("0123456789ABCDEF")).toThrow("Not a hold of this window");
});

/** Main's holds with fake timers: `fire` runs the wait, as if `NATIVE_HOLD_WAIT_MS` passed. */
function holds(capture: () => Promise<string | null> = async () => image) {
  const sent: NativeHold[] = [];
  const timers: (() => void)[] = [];

  const value = createViewHolds({
    capture,
    send: (hold) => sent.push(hold),
    newToken: () => token,
    setTimer: (run) => void timers.push(run),
  });

  return { ...value, sent, fire: () => timers.forEach((run) => run()) };
}

test("a hold shows the still, waits for the web app to say it shows, and ends on release", async () => {
  const { hold, held, sent } = holds();
  let resolved = false;

  const holding = hold(chat, tab).then((release) => {
    resolved = true;

    return release;
  });

  await Promise.resolve();
  await Promise.resolve();
  expect(sent).toEqual([{ chat, tab, phase: "start", token, image }]);
  expect(resolved).toBe(false);

  held(token);
  const release = await holding;

  release();
  release();
  expect(sent).toEqual([
    { chat, tab, phase: "start", token, image },
    { chat, tab, phase: "end", token },
  ]);
});

test("a hold the web app never acknowledges goes ahead when the wait runs out", async () => {
  const { hold, sent, fire } = holds();
  const holding = hold(chat, tab);

  await Promise.resolve();
  await Promise.resolve();
  fire();
  (await holding)();

  expect(sent.map((each) => each.phase)).toEqual(["start", "end"]);
});

test("a tab with no still (hidden window, failed capture) is not held", async () => {
  const none = holds(async () => null);
  (await none.hold(chat, tab))();
  expect(none.sent).toEqual([]);

  const failed = holds(() => Promise.reject(new Error("The tab closed")));
  (await failed.hold(chat, tab))();
  expect(failed.sent).toEqual([]);
});
