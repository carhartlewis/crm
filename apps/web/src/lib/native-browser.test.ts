import { expect, test } from "bun:test";
import type { NativeBrowserBridge, NativeChat } from "@comp/core/desktop";
import type { BrowserPointer } from "@comp/core/browser-stream";
import {
  DESKTOP_PAGE,
  createNativeBrowsers,
  tabLayout,
  tabPlacement,
  type NativeSlot,
  type PageRect,
} from "./native-browser.ts";

const noPointer = {
  subscribePointer: () => () => undefined,
  pointerSnapshot: (): BrowserPointer | null => null,
};

const slot = (tab: string | undefined, overrides: Partial<NativeSlot> = {}): NativeSlot => ({
  tab,
  interactive: true,
  cursor: false,
  display: { fit: "pane", zoom: 1 },
  pointer: noPointer,
  ...overrides,
});

const rect: PageRect = { left: 300, top: 120, width: 640, height: 480 };

test("the slot's tab is shown; the agent's tab keeps working; the rest are parked", () => {
  expect(tabPlacement(slot("A"), rect, { id: "A", agent: false })).toBe("shown");
  expect(tabPlacement(slot("A"), rect, { id: "B", agent: true })).toBe("working");
  expect(tabPlacement(slot("A"), rect, { id: "C", agent: false })).toBe("parked");
  // No pane, or a pane not yet measured: nothing is shown.
  expect(tabPlacement(undefined, rect, { id: "A", agent: false })).toBe("parked");
  expect(tabPlacement(slot("A"), { ...rect, width: 0 }, { id: "A", agent: true })).toBe("working");
});

test("Fit pane lays the page out at the slot's size, zoomed by Chromium", () => {
  const layout = tabLayout("shown", slot("A", { display: { fit: "pane", zoom: 1.25 } }), rect, {
    width: 1,
    height: 1,
  });

  expect(layout.wrapper).toEqual({
    left: 300,
    top: 120,
    width: 640,
    height: 480,
    zIndex: 30,
    opacity: 1,
    pointerEvents: "auto",
  });
  expect(layout.webview).toEqual({ width: 640, height: 480, scale: 1 });
  expect(layout.zoom).toBe(1.25);
  // The agent's pointer is measured in the page's CSS pixels.
  expect(layout.css).toEqual({ width: 512, height: 384 });
});

test("Desktop lays the page out at 1280×800 and scales it to the slot's width", () => {
  const layout = tabLayout("shown", slot("A", { display: { fit: "desktop", zoom: 1.5 } }), rect, {
    width: 1,
    height: 1,
  });

  expect(layout.webview).toEqual({ width: 1280, height: 800, scale: 0.5 });
  expect(layout.box).toEqual({ width: 640, height: 400 });
  expect(layout.css).toEqual(DESKTOP_PAGE);
  expect(layout.zoom).toBe(1);
});

test("a tab that isn't interactive takes no pointer events", () => {
  expect(
    tabLayout("shown", slot("A", { interactive: false }), rect, rect).wrapper.pointerEvents,
  ).toBe("none");
});

test("the agent's tab works behind the app at its last size; parked tabs leave the window", () => {
  const last = { width: 700, height: 500 };

  expect(tabLayout("working", undefined, undefined, last).wrapper).toEqual({
    left: 0,
    top: 0,
    width: 700,
    height: 500,
    zIndex: -1,
    // Not 0: the compositor would skip it, and the agent's screenshots would stall.
    opacity: 0.01,
    pointerEvents: "none",
  });
  expect(tabLayout("parked", undefined, undefined, last).wrapper).toMatchObject({
    left: -100_000,
    top: -100_000,
    opacity: 1,
    zIndex: -1,
  });
});

/** An element as placement sees it: inline styles and attributes. */
function element() {
  const attributes = new Map<string, string>();

  return {
    style: {},
    attributes,
    setAttribute(name: string, value: string) {
      attributes.set(name, value);
    },
  };
}

/** A webview stand-in that records zoom changes. */
function webview() {
  const zooms: number[] = [];

  return Object.assign(element(), {
    zooms,
    getWebContentsId: () => 7,
    goBack() {},
    goForward() {},
    reload() {},
    loadURL: async () => undefined,
    setZoomFactor: (factor: number) => zooms.push(factor),
  });
}

function fakeBridge(initial: Record<string, NativeChat>) {
  let listener: ((chat: string, state: NativeChat | null) => void) | undefined;

  const bridge: NativeBrowserBridge = {
    onChat(next) {
      listener = next;

      return () => undefined;
    },
    chats: async () => initial,
    openTab: async () => "T",
    closeTab: async () => undefined,
    registerTab: async () => undefined,
    clearCookies: async () => undefined,
  };

  return { bridge, push: (chat: string, state: NativeChat | null) => listener?.(chat, state) };
}

const chatState: NativeChat = {
  partition: "persist:comp-browser-0123456789abcdef",
  cookiesImported: false,
  tabs: [
    { id: "A", url: "https://a.example/", title: "A", agent: false },
    { id: "B", url: "https://b.example/", title: "B", agent: true },
  ],
};

test("the store follows the bridge, places hosted tabs into the slot, and parks them on detach", async () => {
  const { bridge, push } = fakeBridge({ "c:s": chatState });
  const browsers = createNativeBrowsers(() => bridge);
  let changes = 0;

  browsers.chats.subscribe(() => changes++);
  await Bun.sleep(0);
  expect(
    browsers.chats
      .snapshot()
      .get("c:s")
      ?.tabs.map((tab) => tab.id),
  ).toEqual(["A", "B"]);
  expect(changes).toBe(1);

  const a = { wrapper: element(), box: element(), webview: webview() };
  const b = { wrapper: element(), box: element(), webview: webview() };

  browsers.host({ chat: "c:s", tab: "A", ...a });
  browsers.host({ chat: "c:s", tab: "B", ...b });

  // No pane open: the agent's tab works behind the app, the other is parked.
  expect(a.wrapper.style).toMatchObject({ left: "-100000px", zIndex: "-1" });
  expect(b.wrapper.style).toMatchObject({ left: "0px", opacity: "0.01", zIndex: "-1" });
  expect(a.wrapper.attributes.get("aria-hidden")).toBe("true");

  // The pane opens on tab A and measures its slot.
  const detach = browsers.attach("c:s", slot("A"));
  let rectChanges = 0;

  browsers.rects.subscribe(() => rectChanges++);
  browsers.measure("c:s", { getBoundingClientRect: () => rect });

  expect(a.wrapper.style).toMatchObject({
    left: "300px",
    top: "120px",
    width: "640px",
    height: "480px",
    zIndex: "30",
    opacity: "1",
    pointerEvents: "auto",
  });
  expect(a.wrapper.attributes.get("aria-hidden")).toBe("false");
  expect(a.webview.style).toMatchObject({ width: "640px", height: "480px", transform: "" });
  expect(browsers.rects.get("c:s")).toEqual(rect);

  // The same rectangle again changes nothing.
  browsers.measure("c:s", { getBoundingClientRect: () => rect });
  expect(rectChanges).toBe(1);

  // Desktop size scales the page into the slot; a zoom reaches Chromium once.
  detach();

  const zoomed = browsers.attach("c:s", slot("A", { display: { fit: "pane", zoom: 1.5 } }));

  browsers.measure("c:s", { getBoundingClientRect: () => rect });
  expect(a.webview.zooms).toEqual([1.5]);
  browsers.place("c:s");
  expect(a.webview.zooms).toEqual([1.5]);
  zoomed();

  const desktop = browsers.attach("c:s", slot("A", { display: { fit: "desktop", zoom: 1 } }));

  browsers.measure("c:s", { getBoundingClientRect: () => rect });
  expect(a.webview.style).toMatchObject({
    width: "1280px",
    height: "800px",
    transform: "scale(0.5)",
  });
  expect(a.box.style).toMatchObject({ width: "640px", height: "400px" });

  // Leaving the pane parks the tab at its last size, never unmounting it.
  desktop();
  expect(a.wrapper.style).toMatchObject({ left: "-100000px", width: "640px", height: "480px" });
  expect(browsers.rects.get("c:s")).toBeUndefined();

  // The pane's webview lookup finds hosted webviews only.
  expect(browsers.webview("c:s", "A")).toBe(a.webview);
  expect(browsers.webview("c:s", "Z")).toBeUndefined();

  // Main says the chat's browser is gone.
  push("c:s", null);
  expect(browsers.chats.snapshot().has("c:s")).toBe(false);
});

test("a stale detach leaves the newer slot alone", () => {
  const browsers = createNativeBrowsers(() => undefined);
  const first = browsers.attach("c:s", slot("A"));

  browsers.attach("c:s", slot("B"));
  first();

  expect(browsers.slots.snapshot().get("c:s")?.tab).toBe("B");
  expect(browsers.available()).toBe(false);
});
