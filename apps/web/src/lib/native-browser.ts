import {
  desktopBridge,
  type NativeBrowserBridge,
  type NativeChat,
  type NativeHold,
  type NativeTab,
} from "@comp/core/desktop";
import type {
  AgentActivityView,
  AgentShotPreview,
  AgentThumbnail,
} from "@comp/ui/components/agent-activity-view";
import type { PanePointer } from "./browser-stream.ts";

/*
 * A chat's native browser in the desktop app (ADR 0049), as T3 Code hosts its preview: one
 * `<webview>` per tab, mounted once at the app root outside the router so route and tab switches
 * never reload a page. The Browser pane renders an empty slot; the host lays the shown tab over
 * it. Hidden tabs are parked, never unmounted: the agent's tab keeps rendering behind the app.
 */

export interface PageRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface NativeDisplay {
  readonly fit: "pane" | "desktop";
  readonly zoom: number;
}

/** Where the agent's pointer comes from: the pane's stream. */
export interface PointerSource {
  subscribePointer(listener: () => void): () => void;
  pointerSnapshot(): PanePointer | null;
}

/** Where the agent's activity comes from: the pane's stream (ADR 0065). */
export interface ActivitySource {
  subscribeActivity(listener: () => void): () => void;
  activitySnapshot(): AgentActivityView | null;
  /** The last done shot's thumbnail while it shows, which outlives the shot's cue. */
  thumbnailSnapshot?(): AgentThumbnail | null;
  /** The shot whose thumbnail is coming or showing, whose still must stay until then. */
  thumbnailShot?(): string | undefined;
}

/** What the pane's slot asks of the host. Replaced, never changed, so the host renders on it. */
export interface NativeSlot {
  readonly tab: string | undefined;
  readonly interactive: boolean;
  /** The agent has control, so its cursor shows. */
  readonly cursor: boolean;
  readonly display: NativeDisplay;
  readonly pointer: PointerSource;
  /** What the agent is doing, drawn over the shown tab. Absent, the tab shows no activity. */
  readonly activity?: ActivitySource;
  /**
   * Counts the times the pane followed the agent to another tab. A change fades the newly shown
   * tab in from half strength (ADR 0065), never from nothing: the page stays composited.
   */
  readonly reveal?: number;
}

/**
 * A still shown over a tab's webview while a screenshot lays its page out at desktop width or
 * grows its scrolling panels (ADR 0065), so the person never sees the page reflow.
 */
export interface TabHold {
  /** The hold the still came with; the host says once it shows (`holds.ready`). */
  readonly id: string;
  /** The page as it showed, as a JPEG data URL. */
  readonly image: string;
  /** The page is back as it was: the still fades out. */
  readonly ending: boolean;
}

/** The tab a native pane shows: the one the person picked, else the agent's, else the first. */
export function nativeShownTab<T extends Pick<NativeTab, "id" | "agent">>(
  tabs: readonly T[],
  picked: string | undefined,
) {
  return tabs.find((tab) => tab.id === picked) ?? tabs.find((tab) => tab.agent) ?? tabs[0];
}

/**
 * What a click on a tab picks. The agent's own tab picks nothing, so the pane follows the agent
 * again, as the sandbox pane does (ADR 0065).
 */
export const pickTab = (tab: Pick<NativeTab, "id" | "agent">) => (tab.agent ? undefined : tab.id);

/**
 * The tab a native pane showed, the agent's tab then, and how many times the pane followed the
 * agent to another one.
 */
export interface PaneFollow {
  readonly tab: string | undefined;
  readonly agent: string | undefined;
  readonly reveal: number;
}

/**
 * The pane's follow after it shows `shown` while the agent is on `agent`: one more reveal when it
 * moved to the agent's tab because the agent changed tabs, not because the person picked it
 * (the agent's own tab included) or the pane just opened.
 */
export function nextFollow(
  previous: PaneFollow,
  shown: Pick<NativeTab, "id" | "agent"> | undefined,
  picked: string | undefined,
  agent: string | undefined,
): PaneFollow {
  if (shown?.id === previous.tab && agent === previous.agent) return previous;

  const followed =
    previous.tab !== undefined &&
    shown?.id !== previous.tab &&
    shown?.agent === true &&
    shown.id !== picked &&
    shown.id !== previous.agent;

  return { tab: shown?.id, agent, reveal: previous.reveal + (followed ? 1 : 0) };
}

/** The page size of Desktop (1280×800) in Browser options. */
export const DESKTOP_PAGE = { width: 1280, height: 800 } as const;

const PARKED_OFFSET = -100_000;

// 0 would let the compositor skip the agent's tab, and its screenshots would stall (as in T3).
const WORKING_OPACITY = 0.01;

export type TabPlacement = "shown" | "working" | "parked";

/** Shown in the slot; working behind the app (the agent's tab); or parked off-window. */
export function tabPlacement(
  slot: NativeSlot | undefined,
  rect: PageRect | undefined,
  tab: Pick<NativeTab, "id" | "agent">,
): TabPlacement {
  if (slot && rect && slot.tab === tab.id && rect.width > 0 && rect.height > 0) return "shown";

  return tab.agent ? "working" : "parked";
}

/**
 * The tab's wrapper, its page box (the page as shown), the webview's CSS size and scale, and the
 * page's CSS size (what the agent's pointer is measured in). Fit pane lays the page out at the
 * slot's size, zoomed by Chromium; Desktop lays it out at 1280×800 and scales it to the width.
 */
export function tabLayout(
  placement: TabPlacement,
  slot: NativeSlot | undefined,
  rect: PageRect | undefined,
  last: { width: number; height: number },
) {
  const shown = placement === "shown" && rect ? rect : undefined;
  const size = shown ?? last;
  const display = slot?.display ?? { fit: "pane", zoom: 1 };
  const desktop = display.fit === "desktop";
  const scale = desktop ? size.width / DESKTOP_PAGE.width : 1;
  const page = desktop ? DESKTOP_PAGE : { width: size.width, height: size.height };

  const wrapper = shown
    ? {
        left: shown.left,
        top: shown.top,
        width: shown.width,
        height: shown.height,
        zIndex: 30,
        opacity: 1,
        pointerEvents: slot?.interactive ? "auto" : "none",
      }
    : {
        left: placement === "working" ? 0 : PARKED_OFFSET,
        top: placement === "working" ? 0 : PARKED_OFFSET,
        width: size.width,
        height: size.height,
        zIndex: -1,
        opacity: placement === "working" ? WORKING_OPACITY : 1,
        pointerEvents: "none",
      };

  return {
    wrapper,
    box: { width: page.width * scale, height: page.height * scale },
    webview: { width: page.width, height: page.height, scale },
    css: desktop
      ? DESKTOP_PAGE
      : { width: size.width / display.zoom, height: size.height / display.zoom },
    zoom: desktop ? 1 : display.zoom,
  };
}

/** What placement writes to: a DOM element's inline style and attributes. */
export interface Placeable {
  readonly style: object;
  setAttribute(name: string, value: string): void;
  /** The Web Animations API, for the reveal of a tab the pane followed the agent to. */
  animate?(keyframes: { opacity: number }[], options: { duration: number; easing: string }): void;
}

/** A followed tab fades in from half strength: 0 would let the compositor skip the page. */
export const REVEAL_KEYFRAMES = [{ opacity: 0.5 }, { opacity: 1 }];

/** 180 ms on the `--ease-out` curve. */
export const REVEAL_TIMING = { duration: 180, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };

/** How long a hold's still may cover a tab when main never ends it. */
export const HOLD_LIMIT_MS = 30_000;

/** How long a hold's still takes to fade once the page is back. */
export const HOLD_FADE_MS = 180;

/** The store's timers and frames, injected so tests control them. */
export interface NativeTiming {
  /** Runs `run` after `ms`; the returned function cancels it. */
  setTimer(run: () => void, ms: number): () => void;
  /** Runs `run` before the next paint. */
  frame(run: () => void): void;
}

const windowTiming: NativeTiming = {
  setTimer(run, ms) {
    const timer = setTimeout(run, ms);

    return () => clearTimeout(timer);
  },
  frame: (run) => requestAnimationFrame(run),
};

/** The slot, measured where it is on screen. */
export interface Measurable {
  getBoundingClientRect(): PageRect;
}

/** Electron's `<webview>` element, once attached. */
export interface ElectronWebview extends Placeable {
  getWebContentsId(): number;
  goBack(): void;
  goForward(): void;
  reload(): void;
  loadURL(url: string): Promise<void>;
  setZoomFactor(factor: number): void;
}

export function isWebview(node: Placeable): node is ElectronWebview {
  return "getWebContentsId" in node;
}

const emit = (listeners: Set<() => void>) => {
  for (const listener of listeners) listener();
};

interface Hosted {
  readonly chat: string;
  readonly tab: string;
  readonly wrapper: Placeable;
  readonly box: Placeable;
  readonly webview: Placeable;
  last: { width: number; height: number };
  zoom: number;
}

const hostKey = (chat: string, tab: string) => `${chat}\u0000${tab}`;

/** Every chat's native browser, by chat key. Replaced, never changed, so React sees each change. */
type NativeChats = ReadonlyMap<string, NativeChat>;

const NO_CHATS: NativeChats = new Map();

/** A tab's held still, with the holds keeping it up and the timer that fades it. */
interface Covering {
  hold: TabHold;
  /** Each hold keeping the still up, with its time limit's cancel. */
  readonly ids: Map<string, () => void>;
  /** Cancels the fade under way. */
  fading?: () => void;
}

/** The store behind the host and the pane. `bridge` is the desktop's, absent outside it. */
export function createNativeBrowsers(
  bridge: () => NativeBrowserBridge | undefined = () => desktopBridge()?.nativeBrowser,
  timing: NativeTiming = windowTiming,
) {
  let chats = NO_CHATS;
  let started = false;
  const chatListeners = new Set<() => void>();
  let slots: ReadonlyMap<string, NativeSlot> = new Map();
  const slotListeners = new Set<() => void>();
  const rects = new Map<string, PageRect>();
  const rectListeners = new Set<() => void>();
  const hosted = new Map<string, Hosted>();
  /** The reveal count each chat's shown tab last placed at. */
  const revealed = new Map<string, number>();
  const covers = new Map<string, Covering>();
  const holdListeners = new Set<() => void>();
  /** Holds whose still is on a shown tab: main hears `held` once the host has drawn it. */
  const unacked = new Set<string>();
  /** Each chat's freeze for a full evidence capture on its shown tab, by activity key. */
  const freezes = new Map<string, { readonly id: string; readonly tab: string }>();
  /** Each chat's subscription to its slot's activity. */
  const watchers = new Map<string, () => void>();

  /** Each chat's current shot thumbnail: its shown page as main captured it at the shot's start. */
  const previews = new Map<string, AgentShotPreview>();
  const previewListeners = new Set<() => void>();

  /** Each chat's still of its shown page for the current shot, by activity key. */
  const captures = new Map<
    string,
    { readonly key: string; readonly image: Promise<string | null> }
  >();

  function start() {
    const desktop = bridge();

    if (started || !desktop) return;

    started = true;
    desktop.onChat((chat, state) => {
      const next = new Map(chats);

      if (state) next.set(chat, state);
      else next.delete(chat);

      chats = next;
      emit(chatListeners);
      place(chat);
    });
    void desktop.chats().then((all) => {
      chats = new Map([...Object.entries(all), ...chats]);
      emit(chatListeners);

      for (const chat of Object.keys(all)) place(chat);

      return chats;
    });
    desktop.onHold?.(receiveHold);
  }

  const shownTab = (chat: string, tab: string) =>
    tabPlacement(slots.get(chat), rects.get(chat), { id: tab, agent: false }) === "shown";

  /** Main is about to lay a tab out for a screenshot, or has given its page back. */
  function receiveHold(hold: NativeHold) {
    if (hold.phase === "end") {
      uncover(hold.chat, hold.tab, hold.token);

      return;
    }

    const covered = cover(hold.chat, hold.tab, hold.token, hold.image);

    // Main may go on once the still shows. A tab that isn't shown, or one already covered, shows
    // nothing that could reflow, so it goes on at once.
    if (covered || !shownTab(hold.chat, hold.tab)) acknowledge(hold.token);
    else unacked.add(hold.token);
  }

  function acknowledge(token: string) {
    unacked.delete(token);
    void bridge()
      ?.held?.(token)
      .catch(() => undefined);
  }

  /**
   * Covers a tab with `image` until `id` is uncovered. A still already up stays: it was taken
   * first, before anything moved. Returns whether one was.
   */
  function cover(chat: string, tab: string, id: string, image: string) {
    const key = hostKey(chat, tab);
    let entry = covers.get(key);
    const covered = Boolean(entry && !entry.hold.ending);

    if (!entry || entry.hold.ending) {
      entry?.fading?.();
      entry = { hold: { id, image, ending: false }, ids: new Map() };
      covers.set(key, entry);
      emit(holdListeners);
    } else {
      // A hold that comes as the last one lets go keeps the still up.
      entry.fading?.();
      entry.fading = undefined;
    }

    entry.ids.get(id)?.();
    entry.ids.set(
      id,
      timing.setTimer(() => uncover(chat, tab, id), HOLD_LIMIT_MS),
    );

    return covered;
  }

  /** `id` no longer holds the tab; once nothing does, its still fades out and goes. */
  function uncover(chat: string, tab: string, id: string) {
    const key = hostKey(chat, tab);
    const entry = covers.get(key);

    unacked.delete(id);

    if (!entry?.ids.has(id)) return;

    entry.ids.get(id)?.();
    entry.ids.delete(id);

    if (entry.ids.size) return;

    let cancelled = false;
    const fade = entry;

    fade.fading = () => {
      cancelled = true;
    };

    // Two frames, so the webview has painted the page at its own size again under the still.
    timing.frame(() =>
      timing.frame(() => {
        if (cancelled || covers.get(key) !== fade) return;

        fade.hold = { ...fade.hold, ending: true };
        emit(holdListeners);
        fade.fading = timing.setTimer(() => {
          if (covers.get(key) !== fade) return;

          covers.delete(key);
          emit(holdListeners);
        }, HOLD_FADE_MS);
      }),
    );
  }

  /**
   * A full evidence capture grows the page's scrolling panels before main's hold: the shown tab
   * is frozen from its start, while the worker waits for it (ADR 0065).
   */
  function followActivity(chat: string) {
    const slot = slots.get(chat);
    const view = slot?.activity?.activitySnapshot();
    const shot = slot?.cursor && view?.kind === "shot" && view.tab === slot.tab ? view : undefined;

    keepPreview(chat, shot);

    const id = shot?.evidence && shot.fullPage && !shot.ended ? `freeze:${shot.key}` : undefined;

    const current = freezes.get(chat);

    if (current?.id === id) return;

    if (current) {
      freezes.delete(chat);
      uncover(chat, current.tab, current.id);
    }

    const image = id && shot ? capture(chat, shot) : undefined;

    if (!id || !shot || !image) return;

    const tab = shot.tab;

    freezes.set(chat, { id, tab });
    void image.then(
      (still) => still && freezes.get(chat)?.id === id && cover(chat, tab, id, still),
    );
  }

  /**
   * Main's still of a chat's shown page as a shot starts, taken once per shot: the shot's
   * thumbnail, and the freeze of a full evidence capture.
   */
  function capture(chat: string, shot: AgentActivityView) {
    const current = captures.get(chat);

    if (current?.key === shot.key) return current.image;

    const freeze = bridge()?.freeze;

    if (!freeze) return undefined;

    const image = freeze(chat, shot.tab).catch(() => null);
    captures.set(chat, { key: shot.key, image });

    return image;
  }

  /**
   * A shot on the shown tab, with the cursor on, keeps main's still of the page as it started,
   * for the thumbnail it slides in once done (ADR 0065).
   */
  function keepPreview(chat: string, shot: AgentActivityView | undefined) {
    // The still lives as long as the shot's cue or its thumbnail, whichever is later.
    const thumbnail = slots.get(chat)?.activity?.thumbnailShot?.();
    const kept = (key: string | undefined) => key === shot?.key || key === thumbnail;

    if (!kept(captures.get(chat)?.key)) captures.delete(chat);

    if (!kept(previews.get(chat)?.key) && previews.delete(chat)) emit(previewListeners);

    if (shot && previews.get(chat)?.key === shot.key) return;

    const image = shot && !shot.ended ? capture(chat, shot) : undefined;

    if (!shot || !image) return;

    void image.then((url) => {
      if (!url || captures.get(chat)?.key !== shot.key) return undefined;

      previews.set(chat, { key: shot.key, url });
      emit(previewListeners);

      return undefined;
    });
  }

  /** Writes every tab of a chat to where it belongs, outside React. */
  function place(chat: string) {
    const tabs = chats.get(chat)?.tabs ?? [];
    const slot = slots.get(chat);
    const rect = rects.get(chat);

    for (const tab of tabs) {
      const entry = hosted.get(hostKey(chat, tab.id));

      if (!entry) continue;

      const placement = tabPlacement(slot, rect, tab);
      const layout = tabLayout(placement, slot, rect, entry.last);

      if (placement === "shown") {
        entry.last = { width: layout.wrapper.width, height: layout.wrapper.height };
        reveal(chat, slot?.reveal, entry.wrapper);
      }

      Object.assign(entry.wrapper.style, {
        left: `${layout.wrapper.left}px`,
        top: `${layout.wrapper.top}px`,
        width: `${layout.wrapper.width}px`,
        height: `${layout.wrapper.height}px`,
        zIndex: String(layout.wrapper.zIndex),
        opacity: String(layout.wrapper.opacity),
        pointerEvents: layout.wrapper.pointerEvents,
      });
      entry.wrapper.setAttribute("aria-hidden", placement === "shown" ? "false" : "true");
      Object.assign(entry.box.style, {
        width: `${layout.box.width}px`,
        height: `${layout.box.height}px`,
      });
      Object.assign(entry.webview.style, {
        width: `${layout.webview.width}px`,
        height: `${layout.webview.height}px`,
        transform: layout.webview.scale === 1 ? "" : `scale(${layout.webview.scale})`,
      });

      if (entry.zoom !== layout.zoom && isWebview(entry.webview)) {
        try {
          entry.webview.setZoomFactor(layout.zoom);
          entry.zoom = layout.zoom;
        } catch {
          // Not attached yet: the next placement sets it.
        }
      }
    }
  }

  /** The pane followed the agent to the tab it now shows: that tab fades in once. */
  function reveal(chat: string, count: number | undefined, wrapper: Placeable) {
    if (count === undefined) return;

    const last = revealed.get(chat);

    revealed.set(chat, count);

    if (last !== undefined && last !== count) wrapper.animate?.(REVEAL_KEYFRAMES, REVEAL_TIMING);
  }

  return {
    available: () => Boolean(bridge()),
    chats: {
      subscribe(listener: () => void) {
        start();
        chatListeners.add(listener);

        return () => chatListeners.delete(listener);
      },
      snapshot: () => chats,
      server: () => NO_CHATS,
    },
    slots: {
      subscribe(listener: () => void) {
        slotListeners.add(listener);

        return () => slotListeners.delete(listener);
      },
      snapshot: () => slots,
    },
    rects: {
      subscribe(listener: () => void) {
        rectListeners.add(listener);

        return () => rectListeners.delete(listener);
      },
      get: (chat: string) => rects.get(chat),
    },
    /** The pane's slot for `chat`, until the returned function is called. */
    attach(chat: string, slot: NativeSlot) {
      const next = new Map(slots);
      next.set(chat, slot);
      slots = next;
      watchers.get(chat)?.();
      watchers.set(
        chat,
        slot.activity?.subscribeActivity(() => followActivity(chat)) ?? (() => undefined),
      );
      emit(slotListeners);
      place(chat);
      followActivity(chat);

      return () => {
        if (slots.get(chat) !== slot) return;

        const rest = new Map(slots);
        rest.delete(chat);
        slots = rest;
        rects.delete(chat);
        watchers.get(chat)?.();
        watchers.delete(chat);
        emit(slotListeners);
        place(chat);

        // A slot replaced with new props attaches again in the same commit; a pane that closed
        // doesn't, and its next one starts counting reveals afresh.
        queueMicrotask(() => {
          if (slots.has(chat)) return;

          revealed.delete(chat);
          followActivity(chat);
        });
      };
    },
    /** The slot moved or resized: the shown tab follows before the next paint. */
    measure(chat: string, element: Measurable) {
      const box = element.getBoundingClientRect();
      const rect = { left: box.left, top: box.top, width: box.width, height: box.height };
      const previous = rects.get(chat);

      if (
        previous &&
        previous.left === rect.left &&
        previous.top === rect.top &&
        previous.width === rect.width &&
        previous.height === rect.height
      )
        return;

      rects.set(chat, rect);
      place(chat);
      emit(rectListeners);
    },
    /** The host mounted a tab's webview. */
    host(entry: Omit<Hosted, "last" | "zoom">) {
      const key = hostKey(entry.chat, entry.tab);
      hosted.set(key, { ...entry, last: { ...DESKTOP_PAGE }, zoom: 1 });
      place(entry.chat);

      return () => {
        if (hosted.get(key)?.webview === entry.webview) hosted.delete(key);
      };
    },
    /** A tab's webview, for the pane's back, forward, reload and address bar. */
    webview(chat: string, tab: string) {
      const node = hosted.get(hostKey(chat, tab))?.webview;

      return node && isWebview(node) ? node : undefined;
    },
    /** Places a chat's tabs again, such as once a webview attached and can zoom. */
    place,
    /** Each chat's current shot thumbnail (ADR 0065). */
    previews: {
      subscribe(listener: () => void) {
        previewListeners.add(listener);

        return () => previewListeners.delete(listener);
      },
      get: (chat: string) => previews.get(chat) ?? null,
    },
    /** The stills covering tabs while main lays their pages out for screenshots (ADR 0065). */
    holds: {
      subscribe(listener: () => void) {
        holdListeners.add(listener);

        return () => holdListeners.delete(listener);
      },
      get: (chat: string, tab: string) => covers.get(hostKey(chat, tab))?.hold,
      /** The host drew the hold's still over the shown page: main may lay it out now. */
      ready(id: string) {
        if (unacked.has(id)) acknowledge(id);
      },
    },
  };
}

export const nativeBrowsers = createNativeBrowsers();
