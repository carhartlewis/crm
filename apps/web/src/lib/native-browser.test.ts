import { expect, test } from "bun:test";
import type { NativeBrowserBridge, NativeChat, NativeHold } from "@comp/core/desktop";
import type { BrowserPointer } from "@comp/core/browser-stream";
import type { AgentActivityView } from "@comp/ui/components/agent-activity-view";
import {
  DESKTOP_PAGE,
  createNativeBrowsers,
  nativeShownTab,
  nextFollow,
  pickTab,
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

const noDetach = () => undefined;

/** Timers and frames that run only when the test says. */
function fakeTiming() {
  let now = 0;
  let timers: { at: number; run: () => void }[] = [];
  let frames: (() => void)[] = [];

  return {
    timing: {
      setTimer(run: () => void, ms: number) {
        const timer = { at: now + ms, run };
        timers.push(timer);

        return () => {
          timers = timers.filter((each) => each !== timer);
        };
      },
      frame(run: () => void) {
        frames.push(run);
      },
    },
    advance(ms: number) {
      now += ms;
      const due = timers.filter((timer) => timer.at <= now);
      timers = timers.filter((timer) => timer.at > now);

      for (const timer of due) timer.run();
    },
    paint() {
      const due = frames;
      frames = [];

      for (const run of due) run();
    },
  };
}

/** A wrapper stand-in that records the animations run on it. */
type Reveal = { keyframes: { opacity: number }[]; options: { duration: number; easing: string } };

function animated() {
  const animations: Reveal[] = [];

  return Object.assign(element(), {
    animations,
    animate(keyframes: Reveal["keyframes"], options: Reveal["options"]) {
      animations.push({ keyframes, options });
    },
  });
}

test("a pane shows the picked tab, else the agent's; picking the agent's tab follows it again", () => {
  const tabs = [
    { id: "A", agent: false },
    { id: "B", agent: true },
  ];

  expect(nativeShownTab(tabs, undefined)?.id).toBe("B");
  expect(nativeShownTab(tabs, pickTab(tabs[0]!))?.id).toBe("A");

  // Clicking the agent's tab picks nothing, so the next agent move takes the pane with it.
  const picked = pickTab(tabs[1]!);

  const moved = [
    { id: "A", agent: false },
    { id: "B", agent: false },
    { id: "C", agent: true },
  ];

  expect(picked).toBeUndefined();
  expect(nativeShownTab(moved, picked)?.id).toBe("C");
  // A tab the person picked stays put when the agent moves.
  expect(nativeShownTab(moved, "A")?.id).toBe("A");
});

test("the pane counts a reveal when it follows the agent, not when the person picks or it opens", () => {
  const opened = nextFollow(
    { tab: undefined, agent: undefined, reveal: 0 },
    { id: "A", agent: true },
    undefined,
    "A",
  );

  expect(opened).toEqual({ tab: "A", agent: "A", reveal: 0 });
  expect(nextFollow(opened, { id: "A", agent: true }, undefined, "A")).toBe(opened);

  const followed = nextFollow(opened, { id: "B", agent: true }, undefined, "B");

  expect(followed).toEqual({ tab: "B", agent: "B", reveal: 1 });
  expect(nextFollow(followed, { id: "A", agent: false }, "A", "B")).toEqual({
    tab: "A",
    agent: "B",
    reveal: 1,
  });
});

test("the person picking the agent's tab is no follow, but the agent moving after is", () => {
  // The person is on A; the agent works on B.
  const parked = { tab: "A", agent: "B", reveal: 0 };
  const agentTab = { id: "B", agent: true };
  const picked = nextFollow(parked, agentTab, pickTab(agentTab), "B");

  expect(picked).toEqual({ tab: "B", agent: "B", reveal: 0 });

  // The agent moves on while the person watches it: that one is a follow.
  expect(nextFollow(picked, { id: "C", agent: true }, undefined, "C")).toEqual({
    tab: "C",
    agent: "C",
    reveal: 1,
  });

  // The agent moving while the person stays on a tab they picked is no follow either.
  const moved = nextFollow(parked, { id: "A", agent: false }, "A", "C");

  expect(moved).toEqual({ tab: "A", agent: "C", reveal: 0 });
});

test("a change of reveal fades the newly shown tab in from half strength, once", async () => {
  const { bridge } = fakeBridge({ "c:s": chatState });
  const browsers = createNativeBrowsers(() => bridge, fakeTiming().timing);
  const a = { wrapper: animated(), box: element(), webview: webview() };
  const b = { wrapper: animated(), box: element(), webview: webview() };

  browsers.chats.subscribe(() => undefined);
  await Bun.sleep(0);
  browsers.host({ chat: "c:s", tab: "A", ...a });
  browsers.host({ chat: "c:s", tab: "B", ...b });

  // The pane attaches its slot and measures it, as NativePage does on every change of its props.
  let detach: () => void = noDetach;

  const show = (next: NativeSlot) => {
    detach();
    detach = browsers.attach("c:s", next);
    browsers.measure("c:s", { getBoundingClientRect: () => rect });
  };

  // Opening the pane, and the person's own pick, play nothing.
  show(slot("A", { reveal: 0 }));
  show(slot("B", { reveal: 0 }));
  expect([...a.wrapper.animations, ...b.wrapper.animations]).toEqual([]);

  // The agent moved and the pane followed it.
  show(slot("A", { reveal: 1 }));
  expect(a.wrapper.animations).toEqual([
    {
      keyframes: [{ opacity: 0.5 }, { opacity: 1 }],
      options: { duration: 180, easing: "cubic-bezier(0.23, 1, 0.32, 1)" },
    },
  ]);
  // Never from nothing: the compositor would skip the page.
  expect(a.wrapper.animations.flatMap((each) => each.keyframes)).not.toContainEqual({
    opacity: 0,
  });

  // Placing again, such as on a resize, doesn't replay it.
  browsers.place("c:s");
  expect(a.wrapper.animations).toHaveLength(1);

  // A pane that closes and opens again starts counting afresh, and plays nothing on opening.
  detach();
  await Bun.sleep(0);
  detach = noDetach;
  show(slot("B", { reveal: 0 }));
  expect(b.wrapper.animations).toEqual([]);
});

function holdBridge() {
  const { bridge } = fakeBridge({ "c:s": chatState });
  let listener: ((hold: NativeHold) => void) | undefined;
  const acked: string[] = [];
  const frozen: string[] = [];
  let freezeImage: string | null = "data:image/jpeg;base64,RlJFRVpF";

  const withHolds: NativeBrowserBridge = {
    ...bridge,
    onHold(next) {
      listener = next;

      return () => undefined;
    },
    held: async (token) => {
      acked.push(token);
    },
    freeze: async (_chat, tab) => {
      frozen.push(tab);

      return freezeImage;
    },
  };

  return {
    bridge: withHolds,
    acked,
    frozen,
    noFreeze: () => {
      freezeImage = null;
    },
    hold: (hold: NativeHold) => listener?.(hold),
  };
}

const STILL = "data:image/jpeg;base64,U1RJTEw=";

test("a hold on a tab that isn't shown goes on at once; one on the shown tab waits for its still", async () => {
  const desktop = holdBridge();
  const clock = fakeTiming();
  const browsers = createNativeBrowsers(() => desktop.bridge, clock.timing);

  browsers.chats.subscribe(() => undefined);
  browsers.attach("c:s", slot("A"));
  browsers.measure("c:s", { getBoundingClientRect: () => rect });

  desktop.hold({ chat: "c:s", tab: "B", phase: "start", token: "t1", image: STILL });
  await Bun.sleep(0);
  expect(desktop.acked).toEqual(["t1"]);
  // It still covers the tab, in case the person turns to it mid-shot.
  expect(browsers.holds.get("c:s", "B")).toEqual({ id: "t1", image: STILL, ending: false });

  desktop.hold({ chat: "c:s", tab: "A", phase: "start", token: "t2", image: STILL });
  await Bun.sleep(0);
  expect(desktop.acked).toEqual(["t1"]);
  browsers.holds.ready("t2");
  browsers.holds.ready("t2");
  await Bun.sleep(0);
  expect(desktop.acked).toEqual(["t1", "t2"]);
});

test("a hold's still fades two frames after its end, and goes after its fade", () => {
  const desktop = holdBridge();
  const clock = fakeTiming();
  const browsers = createNativeBrowsers(() => desktop.bridge, clock.timing);
  let changes = 0;

  browsers.chats.subscribe(() => undefined);
  browsers.holds.subscribe(() => changes++);
  desktop.hold({ chat: "c:s", tab: "A", phase: "start", token: "t1", image: STILL });
  desktop.hold({ chat: "c:s", tab: "A", phase: "end", token: "t1" });
  expect(browsers.holds.get("c:s", "A")?.ending).toBe(false);

  clock.paint();
  expect(browsers.holds.get("c:s", "A")?.ending).toBe(false);
  clock.paint();
  expect(browsers.holds.get("c:s", "A")?.ending).toBe(true);

  clock.advance(180);
  expect(browsers.holds.get("c:s", "A")).toBeUndefined();
  expect(changes).toBe(3);
});

test("a hold main never ends lets go after 30 s", () => {
  const desktop = holdBridge();
  const clock = fakeTiming();
  const browsers = createNativeBrowsers(() => desktop.bridge, clock.timing);

  browsers.chats.subscribe(() => undefined);
  desktop.hold({ chat: "c:s", tab: "A", phase: "start", token: "t1", image: STILL });
  clock.advance(29_999);
  expect(browsers.holds.get("c:s", "A")).toBeDefined();
  clock.advance(1);
  clock.paint();
  clock.paint();
  clock.advance(180);
  expect(browsers.holds.get("c:s", "A")).toBeUndefined();
});

/** An activity source the test drives, as the pane's stream would. */
function activitySource() {
  let view: AgentActivityView | null = null;
  let coming: string | undefined;
  const listeners = new Set<() => void>();

  return {
    source: {
      subscribeActivity(listener: () => void) {
        listeners.add(listener);

        return () => listeners.delete(listener);
      },
      activitySnapshot: () => view,
      thumbnailShot: () => coming,
    },
    set(next: AgentActivityView | null, thumbnailShot?: string) {
      view = next;
      coming = thumbnailShot;

      for (const listener of listeners) listener();
    },
  };
}

const evidence: AgentActivityView = {
  key: "r:1",
  chipKey: "r:1",
  kind: "shot",
  label: "Capturing the whole page as evidence",
  chip: true,
  ended: false,
  fullPage: true,
  evidence: true,
  drag: true,
  tab: "A",
};

test("a full evidence capture on the shown tab freezes it from the start, and a later hold goes on at once", async () => {
  const desktop = holdBridge();
  const clock = fakeTiming();
  const browsers = createNativeBrowsers(() => desktop.bridge, clock.timing);
  const activity = activitySource();

  browsers.chats.subscribe(() => undefined);
  browsers.attach("c:s", slot("A", { cursor: true, activity: activity.source }));
  browsers.measure("c:s", { getBoundingClientRect: () => rect });

  activity.set(evidence);
  await Bun.sleep(0);
  expect(desktop.frozen).toEqual(["A"]);
  expect(browsers.holds.get("c:s", "A")?.image).toBe("data:image/jpeg;base64,RlJFRVpF");

  // Main's own hold finds the page covered already.
  desktop.hold({ chat: "c:s", tab: "A", phase: "start", token: "t1", image: STILL });
  await Bun.sleep(0);
  expect(desktop.acked).toEqual(["t1"]);
  expect(browsers.holds.get("c:s", "A")?.image).toBe("data:image/jpeg;base64,RlJFRVpF");

  // The still stays until both the hold and the capture have ended.
  desktop.hold({ chat: "c:s", tab: "A", phase: "end", token: "t1" });
  clock.paint();
  clock.paint();
  expect(browsers.holds.get("c:s", "A")?.ending).toBe(false);

  activity.set({ ...evidence, ended: true, outcome: "done", label: "Saved as evidence" });
  clock.paint();
  clock.paint();
  expect(browsers.holds.get("c:s", "A")?.ending).toBe(true);
});

test("only a full evidence capture on the shown tab, with the cursor on, freezes it", async () => {
  const desktop = holdBridge();
  const browsers = createNativeBrowsers(() => desktop.bridge, fakeTiming().timing);
  const activity = activitySource();

  browsers.chats.subscribe(() => undefined);
  const detach = browsers.attach("c:s", slot("A", { cursor: true, activity: activity.source }));

  activity.set({ ...evidence, fullPage: false });
  await Bun.sleep(0);
  expect(browsers.holds.get("c:s", "A")).toBeUndefined();
  activity.set({ ...evidence, key: "r:2", evidence: false });
  await Bun.sleep(0);
  expect(browsers.holds.get("c:s", "A")).toBeUndefined();
  activity.set({ ...evidence, key: "r:3", tab: "B" });
  detach();
  browsers.attach("c:s", slot("A", { cursor: false, activity: activity.source }));
  activity.set({ ...evidence, key: "r:4" });
  await Bun.sleep(0);
  expect(browsers.holds.get("c:s", "A")).toBeUndefined();
  // Each shot on the shown tab with the cursor on still takes one still, for its thumbnail.
  expect(desktop.frozen).toEqual(["A", "A"]);
});

test("a shot on the shown tab keeps main's still as its thumbnail, taken once per shot", async () => {
  const desktop = holdBridge();
  const browsers = createNativeBrowsers(() => desktop.bridge, fakeTiming().timing);
  const activity = activitySource();
  let heard = 0;

  browsers.chats.subscribe(() => undefined);
  browsers.previews.subscribe(() => heard++);
  browsers.attach("c:s", slot("A", { cursor: true, activity: activity.source }));

  activity.set(evidence);
  await Bun.sleep(0);
  // The freeze of a full evidence capture and the thumbnail share the one still.
  expect(desktop.frozen).toEqual(["A"]);
  expect(browsers.previews.get("c:s")).toEqual({
    key: "r:1",
    url: "data:image/jpeg;base64,RlJFRVpF",
  });

  activity.set({ ...evidence, ended: true, outcome: "done", label: "Saved as evidence" });
  await Bun.sleep(0);
  expect(browsers.previews.get("c:s")?.key).toBe("r:1");
  expect(desktop.frozen).toEqual(["A"]);

  activity.set(null);
  expect(browsers.previews.get("c:s")).toBeNull();
  expect(heard).toBe(2);
});

test("a shot that isn't on the shown tab, or with no still, has no thumbnail", async () => {
  const desktop = holdBridge();
  const browsers = createNativeBrowsers(() => desktop.bridge, fakeTiming().timing);
  const activity = activitySource();

  browsers.chats.subscribe(() => undefined);
  browsers.attach("c:s", slot("A", { cursor: true, activity: activity.source }));

  activity.set({ ...evidence, tab: "B" });
  await Bun.sleep(0);
  expect(browsers.previews.get("c:s")).toBeNull();

  desktop.noFreeze();
  activity.set({ ...evidence, key: "r:2" });
  await Bun.sleep(0);
  expect(browsers.previews.get("c:s")).toBeNull();
});

test("a freeze that ends before its still comes shows nothing", async () => {
  const desktop = holdBridge();
  const browsers = createNativeBrowsers(() => desktop.bridge, fakeTiming().timing);
  const activity = activitySource();

  browsers.chats.subscribe(() => undefined);
  browsers.attach("c:s", slot("A", { cursor: true, activity: activity.source }));
  activity.set(evidence);
  activity.set({ ...evidence, ended: true, outcome: "failed" });
  await Bun.sleep(0);
  expect(desktop.frozen).toEqual(["A"]);
  expect(browsers.holds.get("c:s", "A")).toBeUndefined();
});

test("a slot without activity methods still places and shows no freeze", () => {
  const desktop = holdBridge();
  const browsers = createNativeBrowsers(() => desktop.bridge, fakeTiming().timing);
  const a = { wrapper: element(), box: element(), webview: webview() };

  browsers.host({ chat: "c:s", tab: "A", ...a });
  browsers.chats.subscribe(() => undefined);
  browsers.attach("c:s", {
    tab: "A",
    interactive: true,
    cursor: true,
    display: { fit: "pane", zoom: 1 },
    pointer: noPointer,
  });
  browsers.measure("c:s", { getBoundingClientRect: () => rect });
  expect(desktop.frozen).toEqual([]);
});

test("a shot's still stays while its thumbnail is coming or showing, after the next step starts", async () => {
  const desktop = holdBridge();
  const browsers = createNativeBrowsers(() => desktop.bridge, fakeTiming().timing);
  const activity = activitySource();

  browsers.chats.subscribe(() => undefined);
  browsers.attach("c:s", slot("A", { cursor: true, activity: activity.source }));

  activity.set({ ...evidence, fullPage: false });
  await Bun.sleep(0);
  activity.set({ ...evidence, key: "r:2", kind: "navigate", label: "Opening example.com" }, "r:1");
  expect(browsers.previews.get("c:s")?.key).toBe("r:1");

  activity.set(null);
  expect(browsers.previews.get("c:s")).toBeNull();
});
