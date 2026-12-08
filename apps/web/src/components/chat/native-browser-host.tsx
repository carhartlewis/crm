import { useCallback, useState, useSyncExternalStore } from "react";
import { desktopBridge, type NativeTab } from "@comp/core/desktop";
import { AgentCursor } from "@comp/ui/components/agent-cursor";
import { cn } from "@comp/ui/lib/utils";
import { isWebview, nativeBrowsers, tabLayout } from "../../lib/native-browser.ts";
import { PaneActivity } from "./pane-activity.tsx";

/**
 * Electron reads `allowpopups` at attach, and React drops `true` for unknown attributes: the
 * attribute is set on the element before React attaches it to the document.
 */
const allowPopups = (node: HTMLElement | null) => node?.setAttribute("allowpopups", "true");

/**
 * Every chat's native browser tabs (ADR 0049), mounted once at the app root outside the router, as
 * T3 Code's ElectronBrowserHost does: a route or tab switch never reloads a page. Each tab's
 * placement is written outside React (`nativeBrowsers.place`); the Browser pane only renders a slot.
 */
export function NativeBrowserHost() {
  const chats = useSyncExternalStore(
    nativeBrowsers.chats.subscribe,
    nativeBrowsers.chats.snapshot,
    nativeBrowsers.chats.server,
  );

  if (!nativeBrowsers.available()) return null;

  // Electron destroys a moved webview's page, so tabs render in a fixed order, never the display one.
  const tabs = [...chats]
    .flatMap(([chat, state]) =>
      state.tabs.map((tab) => ({ chat, partition: state.partition, tab })),
    )
    .toSorted((a, b) => (`${a.chat}:${a.tab.id}` < `${b.chat}:${b.tab.id}` ? -1 : 1));

  return (
    <div className="contents" data-native-browser-host>
      {tabs.map(({ chat, partition, tab }) => (
        <HostedTab key={`${chat}:${tab.id}`} chat={chat} partition={partition} tab={tab} />
      ))}
    </div>
  );
}

function HostedTab({ chat, partition, tab }: { chat: string; partition: string; tab: NativeTab }) {
  // Electron reads `src` and `partition` when the page attaches; later changes would navigate.
  const [src] = useState(() => tab.url || "about:blank");

  // Stable per tab: a new ref callback would detach and attach the webview's listeners on every
  // render of the host.
  const attach = useCallback(
    (wrapper: HTMLDivElement | null) => {
      const box = wrapper?.firstElementChild;
      const webview = box?.querySelector("webview");

      if (!wrapper || !(box instanceof HTMLElement) || !(webview instanceof HTMLElement)) return;

      let registered = 0;

      const register = () => {
        if (!isWebview(webview)) return;

        let id: number;

        // Electron throws until the page's first dom-ready, even after did-attach.
        try {
          id = webview.getWebContentsId();
        } catch {
          return;
        }

        // did-attach and dom-ready can both see the same page; a new page (a crash) has a new id.
        if (!Number.isInteger(id) || id <= 0 || id === registered) return;

        registered = id;
        void desktopBridge()
          ?.nativeBrowser?.registerTab(chat, tab.id, id)
          .then(() => nativeBrowsers.place(chat))
          .catch(() => undefined);
      };

      // Clicks in the page never reach this document: tell open menus and popovers to close.
      const dismiss = () =>
        webview.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }),
        );

      webview.addEventListener("did-attach", register);
      webview.addEventListener("dom-ready", register);
      webview.addEventListener("focus", dismiss);

      const unhost = nativeBrowsers.host({ chat, tab: tab.id, wrapper, box, webview });

      return () => {
        unhost();
        webview.removeEventListener("did-attach", register);
        webview.removeEventListener("dom-ready", register);
        webview.removeEventListener("focus", dismiss);
      };
    },
    [chat, tab.id],
  );

  return (
    <div
      ref={attach}
      className="fixed overflow-hidden bg-background"
      style={{ left: -100_000, top: -100_000, width: 1280, height: 800, zIndex: -1 }}
      aria-hidden
      data-native-browser-tab={tab.id}
    >
      <div className="relative overflow-hidden">
        <webview
          src={src}
          partition={partition}
          // Main turns each popup into a tab of this chat.
          ref={allowPopups}
          className="absolute top-0 left-0 flex bg-white"
          style={{ transformOrigin: "top left" }}
        />
        <TabHoldStill chat={chat} tab={tab} />
        <TabActivity chat={chat} tab={tab} />
        {/* After the activity, so the agent's pointer draws over its chip. */}
        <TabCursor chat={chat} tab={tab} />
      </div>
    </div>
  );
}

const noPointer = () => () => undefined;

const useSlot = (chat: string) =>
  useSyncExternalStore(nativeBrowsers.slots.subscribe, () =>
    nativeBrowsers.slots.snapshot().get(chat),
  );

/**
 * The tab's page as it showed, over its webview while a screenshot lays the page out at desktop
 * width (ADR 0065). It is the same picture as the page, so it shows at once and only fades when
 * the page is back. It takes the person's clicks meanwhile: the page under it has moved.
 */
function TabHoldStill({ chat, tab }: { chat: string; tab: NativeTab }) {
  const hold = useSyncExternalStore(nativeBrowsers.holds.subscribe, () =>
    nativeBrowsers.holds.get(chat, tab.id),
  );

  if (!hold) return null;

  return <HoldImage key={hold.id} id={hold.id} image={hold.image} ending={hold.ending} />;
}

function HoldImage({ id, image, ending }: { id: string; image: string; ending: boolean }) {
  // Main goes on once the still is drawn, so the page never reflows in sight.
  const drawn = useCallback(
    (node: HTMLImageElement | null) => {
      if (!node) return;

      void node
        .decode()
        .catch(() => undefined)
        .then(() => requestAnimationFrame(() => nativeBrowsers.holds.ready(id)));
    },
    [id],
  );

  return (
    <img
      ref={drawn}
      src={image}
      alt=""
      draggable={false}
      data-native-hold
      className={cn(
        "absolute inset-0 size-full cursor-progress select-none transition-opacity duration-180 ease-fade",
        ending && "opacity-0",
      )}
    />
  );
}

/** What the agent is doing (ADR 0065), over the tab while the pane shows it. */
function TabActivity({ chat, tab }: { chat: string; tab: NativeTab }) {
  const slot = useSlot(chat);

  const activity = useSyncExternalStore(
    slot?.activity?.subscribeActivity ?? noPointer,
    () => slot?.activity?.activitySnapshot() ?? null,
  );

  const preview = useSyncExternalStore(nativeBrowsers.previews.subscribe, () =>
    nativeBrowsers.previews.get(chat),
  );

  const thumbnail = useSyncExternalStore(
    slot?.activity?.subscribeActivity ?? noPointer,
    () => slot?.activity?.thumbnailSnapshot?.() ?? null,
  );

  const rect = useSyncExternalStore(nativeBrowsers.rects.subscribe, () =>
    nativeBrowsers.rects.get(chat),
  );

  if (!slot || slot.tab !== tab.id) return null;

  return (
    <PaneActivity
      activity={activity}
      shownTab={tab.id}
      // The slot hides the cursor only while the agent waits for the person to sign in.
      waitingForSignin={!slot.cursor}
      agentTab={tab.agent ? tab.id : undefined}
      thumbnail={thumbnail}
      preview={preview}
      size={rect && tabLayout("shown", slot, rect, rect).css}
    />
  );
}

/** The agent's cursor over its own tab while it has control and the pane shows that tab. */
function TabCursor({ chat, tab }: { chat: string; tab: NativeTab }) {
  const slot = useSlot(chat);

  const rect = useSyncExternalStore(nativeBrowsers.rects.subscribe, () =>
    nativeBrowsers.rects.get(chat),
  );

  const pointer = useSyncExternalStore(
    slot?.pointer.subscribePointer ?? noPointer,
    () => slot?.pointer.pointerSnapshot() ?? null,
  );

  if (!slot?.cursor || !rect || !pointer || slot.tab !== tab.id || pointer.tab !== tab.id)
    return null;

  const { css } = tabLayout("shown", slot, rect, rect);

  return (
    <AgentCursor
      x={Math.min(1, Math.max(0, pointer.x / css.width))}
      y={Math.min(1, Math.max(0, pointer.y / css.height))}
      phase={pointer.phase}
      sequence={pointer.sequence}
      gone={pointer.gone}
    />
  );
}
