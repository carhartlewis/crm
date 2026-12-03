/**
 * The page `native-host-check.ts` loads in Electron: the app's real `NativeBrowserHost` (its own
 * React root, as in main.tsx) and `NativePage` slot, with a fake desktop bridge that serves three
 * tabs and records registrations. `window.__check` lets the check move the pane and read placement.
 */
import { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { NativeBrowserBridge, NativeChat } from "@comp/core/desktop";
import { NativeBrowserHost } from "../src/components/chat/native-browser-host.tsx";
import { NativePage } from "../src/components/chat/native-page.tsx";

const chat = "chat:session";

const state: NativeChat = {
  partition: "persist:comp-browser-0123456789abcdef",
  cookiesImported: false,
  tabs: [
    { id: "A", url: `${location.origin}/color?c=blue`, title: "A", agent: false },
    { id: "B", url: `${location.origin}/color?c=lime`, title: "B", agent: true },
    { id: "C", url: `${location.origin}/color?c=yellow`, title: "C", agent: false },
  ],
};

const registered: { chat: string; tab: string; id: number }[] = [];

const bridge: NativeBrowserBridge = {
  onChat: () => () => undefined,
  chats: async () => ({ [chat]: state }),
  openTab: async () => "A",
  closeTab: async () => undefined,
  async registerTab(key, tab, id) {
    registered.push({ chat: key, tab, id });
  },
  clearCookies: async () => undefined,
};

Object.defineProperty(window, "compDesktop", {
  value: { platform: "darwin", nativeBrowser: bridge },
});

interface Pane {
  tab: string;
  open: boolean;
  menu: boolean;
  rect: { left: number; top: number; width: number; height: number };
}

let pane: Pane = {
  tab: "A",
  open: true,
  menu: false,
  rect: { left: 200, top: 100, width: 600, height: 400 },
};

const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};

const display = { fit: "pane", zoom: 1 } as const;

const pointer = {
  subscribePointer: () => () => undefined,
  pointerSnapshot: () => null,
};

const noop = () => undefined;

function PaneView() {
  const current = useSyncExternalStore(subscribe, () => pane);
  const { rect } = current;

  return (
    <>
      <div id="pane" style={{ position: "absolute", display: "flex", ...rect }}>
        {current.open && (
          <NativePage
            chat={chat}
            tab={current.tab}
            interactive
            cursor={false}
            display={display}
            pointer={pointer}
            onWatching={noop}
          />
        )}
      </div>
      {current.menu && (
        <div
          id="menu"
          style={{
            position: "fixed",
            left: rect.left + 20,
            top: rect.top + 20,
            width: 120,
            height: 120,
            background: "red",
            zIndex: 50,
          }}
        />
      )}
    </>
  );
}

const box = (node: Element | null) => {
  if (!node) return null;

  const { left, top, width, height } = node.getBoundingClientRect();

  return {
    left: Math.round(left),
    top: Math.round(top),
    width: Math.round(width),
    height: Math.round(height),
  };
};

Object.assign(window, {
  __check: {
    set(next: Partial<Pane>) {
      pane = { ...pane, ...next };

      for (const listener of listeners) listener();
    },
    read() {
      const tabs = Object.fromEntries(
        [...document.querySelectorAll<HTMLElement>("[data-native-browser-tab]")].map((wrapper) => [
          wrapper.dataset["nativeBrowserTab"],
          {
            box: box(wrapper),
            opacity: wrapper.style.opacity,
            hidden: wrapper.getAttribute("aria-hidden"),
          },
        ]),
      );

      return {
        registered,
        webviews: document.querySelectorAll("webview").length,
        slot: box(document.querySelector("[data-native-browser-slot]")),
        tabs,
      };
    },
  },
});

const paneRoot = document.getElementById("app");
const hostRoot = document.getElementById("host");

if (paneRoot && hostRoot) {
  createRoot(paneRoot).render(<PaneView />);
  createRoot(hostRoot).render(<NativeBrowserHost />);
}
