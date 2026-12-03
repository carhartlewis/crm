import {
  desktopBridge,
  type NativeBrowserBridge,
  type NativeChat,
  type NativeTab,
} from "@comp/core/desktop";
import type { BrowserPointer } from "@comp/core/browser-stream";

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
  pointerSnapshot(): BrowserPointer | null;
}

/** What the pane's slot asks of the host. Replaced, never changed, so the host renders on it. */
export interface NativeSlot {
  readonly tab: string | undefined;
  readonly interactive: boolean;
  /** The agent has control, so its cursor shows. */
  readonly cursor: boolean;
  readonly display: NativeDisplay;
  readonly pointer: PointerSource;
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
}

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

/** The store behind the host and the pane. `bridge` is the desktop's, absent outside it. */
export function createNativeBrowsers(
  bridge: () => NativeBrowserBridge | undefined = () => desktopBridge()?.nativeBrowser,
) {
  let chats = NO_CHATS;
  let started = false;
  const chatListeners = new Set<() => void>();
  let slots: ReadonlyMap<string, NativeSlot> = new Map();
  const slotListeners = new Set<() => void>();
  const rects = new Map<string, PageRect>();
  const rectListeners = new Set<() => void>();
  const hosted = new Map<string, Hosted>();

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

      if (placement === "shown")
        entry.last = { width: layout.wrapper.width, height: layout.wrapper.height };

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
      emit(slotListeners);
      place(chat);

      return () => {
        if (slots.get(chat) !== slot) return;

        const rest = new Map(slots);
        rest.delete(chat);
        slots = rest;
        rects.delete(chat);
        emit(slotListeners);
        place(chat);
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
  };
}

export const nativeBrowsers = createNativeBrowsers();
