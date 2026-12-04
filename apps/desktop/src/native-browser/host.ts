import type { NativeChat, NativeTab } from "@comp/core/desktop";
import type { BrowserTab, BrowserTabs, CdpParams } from "./cdp.ts";
import { noTrace, type Trace } from "./trace.ts";

/** What main reads and drives of a registered webview: its page and its debugger. */
export interface TabDriver {
  url(): string;
  title(): string;
  send(method: string, params: CdpParams | undefined): Promise<CdpParams>;
  onEvent(listener: (method: string, params: CdpParams) => void): () => void;
  /** Detaches the tab's debugger until the agent's next command (ADR 0050). */
  release?(): void;
}

interface Tab {
  readonly id: string;
  url: string;
  title: string;
  /**
   * Where the tab is going while a page loads: the web app shows it at once, so a new tab reads
   * as the page the agent opens rather than a blank one. The agent still sees `url`.
   */
  pending?: string | undefined;
  driver?: TabDriver;
  /** Settles a `create` waiting for the web app to mount and register the tab. */
  registered?: { resolve: () => void; reject: (error: Error) => void };
}

interface Chat {
  readonly partition: string;
  tabs: Tab[];
  agentTab: string | undefined;
  readonly listeners: Set<(change: "created" | "changed" | "destroyed", tab: BrowserTab) => void>;
}

/** The most tabs one chat's browser keeps, as the sandbox browser's tab list. */
export const NATIVE_TAB_LIMIT = 20;

/** How long a tab the agent opens may take to mount in the web app. */
export const NATIVE_TAB_REGISTER_MS = 10_000;

/**
 * Every chat's native browser in this window (ADR 0049). Main owns the tab lists: the agent opens
 * tabs over CDP and the person through the bridge, and the web app mounts one `<webview>` per tab
 * and registers it here. Electron stays outside: drivers come in already attached.
 */
export function createNativeBrowsers(options: {
  /** Tells the web app a chat's browser changed (null: it's gone). */
  publish(chat: string, state: NativeChat | null): void;
  newId(): string;
  /** Whether a partition's cookies were imported since the app started. */
  cookiesImported?: (partition: string) => boolean;
  setTimer?: (run: () => void, ms: number) => void;
  trace?: Trace;
}) {
  const chats = new Map<string, Chat>();
  const saved = new Map<string, { state: NativeChat }>();
  const setTimer = options.setTimer ?? setTimeout;
  const trace = options.trace ?? noTrace;

  const snapshot = (chat: Chat): NativeChat => ({
    partition: chat.partition,
    tabs: chat.tabs.map(
      (tab): NativeTab => ({
        id: tab.id,
        url: tab.pending ?? tab.url,
        title: tab.pending ? "" : tab.title,
        agent: tab.id === chat.agentTab,
      }),
    ),
    cookiesImported: options.cookiesImported?.(chat.partition) ?? false,
  });

  const publish = (key: string, chat: Chat) => options.publish(key, snapshot(chat));

  function browserTab(key: string, chat: Chat, tab: Tab): BrowserTab {
    return {
      id: tab.id,
      url: () => tab.url,
      title: () => tab.title,
      async send(method, params) {
        if (!tab.driver) throw new Error("This tab isn't ready");

        // Reading leaves the agent's tab where it is; acting on a tab makes it the agent's.
        if (chat.agentTab !== tab.id && /^(?:Input|Page\.navigate|Page\.reload)/.test(method)) {
          chat.agentTab = tab.id;
          publish(key, chat);
        }

        return tab.driver.send(method, params);
      },
      onEvent: (listener) => tab.driver?.onEvent(listener) ?? (() => undefined),
      release: () => tab.driver?.release?.(),
    };
  }

  function tell(key: string, chat: Chat, change: "created" | "changed" | "destroyed", tab: Tab) {
    const shown = browserTab(key, chat, tab);

    for (const listener of chat.listeners) listener(change, shown);
  }

  function find(key: string, id: string) {
    const chat = chats.get(key);
    const tab = chat?.tabs.find((each) => each.id === id);

    return chat && tab ? { chat, tab } : undefined;
  }

  const browsers = {
    /** Starts a chat's browser in `partition`, or returns the one it has. */
    ensure(key: string, partition: string) {
      const existing = chats.get(key);

      if (existing) {
        if (existing.partition !== partition)
          throw new Error("This browser belongs to another member");

        return existing;
      }

      const chat: Chat = {
        partition,
        tabs: [],
        agentTab: undefined,
        listeners: new Set(),
      };

      const previous = saved.get(key);
      saved.delete(key);

      if (previous?.state.partition === partition) {
        for (const tab of previous.state.tabs) {
          const id = options.newId();
          chat.tabs.push({ id, url: tab.url, title: tab.title });

          if (tab.agent) chat.agentTab = id;
        }
      }

      chats.set(key, chat);
      publish(key, chat);

      return chat;
    },
    has: (key: string) => chats.has(key),
    /** Sends every chat in `partition` again, such as after its cookies were imported. */
    republish(partition: string) {
      for (const [key, chat] of chats) if (chat.partition === partition) publish(key, chat);
    },
    snapshot(key: string) {
      const chat = chats.get(key);

      return chat ? snapshot(chat) : null;
    },
    all() {
      return Object.fromEntries([...chats].map(([key, chat]) => [key, snapshot(chat)]));
    },
    /** Opens a tab; resolves with its id once the web app has mounted and registered it. */
    async open(key: string, url: string) {
      const chat = chats.get(key);

      if (!chat) throw new Error("This chat has no browser");

      if (chat.tabs.length >= NATIVE_TAB_LIMIT)
        throw new Error("Close a tab before opening another");

      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const tab: Tab = { id: options.newId(), url, title: "", registered: { resolve, reject } };

      chat.tabs.push(tab);
      publish(key, chat);
      setTimer(() => {
        if (!tab.registered) return;

        tab.registered = undefined;
        trace("tab.unmounted", { chat: key, tab: tab.id, url });
        reject(new Error("The desktop app couldn't open the tab"));
        browsers.close(key, tab.id);
      }, NATIVE_TAB_REGISTER_MS);
      await promise;

      return tab.id;
    },
    close(key: string, id: string) {
      const found = find(key, id);

      if (!found) return;

      trace("tab.closed", { chat: key, tab: id, url: found.tab.url });
      found.chat.tabs = found.chat.tabs.filter((tab) => tab !== found.tab);

      if (found.chat.agentTab === id) found.chat.agentTab = undefined;

      found.tab.registered?.reject(new Error("The tab closed"));
      found.tab.registered = undefined;
      tell(key, found.chat, "destroyed", found.tab);
      found.tab.driver = undefined;
      publish(key, found.chat);
    },
    /** The web app mounted `id` and main attached its debugger. */
    register(key: string, id: string, driver: TabDriver) {
      const found = find(key, id);

      if (!found) throw new Error("No such tab");

      const first = !found.tab.driver;
      found.tab.driver = driver;
      found.tab.url = driver.url() || found.tab.url;
      found.tab.title = driver.title();
      found.tab.registered?.resolve();
      found.tab.registered = undefined;
      tell(key, found.chat, first ? "created" : "changed", found.tab);
    },
    /** The tab started loading `url` in its main frame. */
    opening(key: string, id: string, url: string) {
      const found = find(key, id);

      if (!found?.tab.driver || url === found.tab.url || url === found.tab.pending) return;

      found.tab.pending = url;
      publish(key, found.chat);
    },
    /** The tab navigated, stopped loading or changed its title. */
    changed(key: string, id: string) {
      const found = find(key, id);

      if (!found?.tab.driver) return;

      const { driver } = found.tab;
      const waited = found.tab.pending !== undefined;

      found.tab.pending = undefined;

      if (driver.url() !== found.tab.url || driver.title() !== found.tab.title) {
        found.tab.url = driver.url();
        found.tab.title = driver.title();
        tell(key, found.chat, "changed", found.tab);
      } else if (!waited) return;

      publish(key, found.chat);
    },
    /** The tab's webview went away (its page crashed or the web app unmounted it). */
    unregister(key: string, id: string) {
      const found = find(key, id);

      if (!found?.tab.driver) return;

      trace("tab.gone", { chat: key, tab: id, url: found.tab.url });
      tell(key, found.chat, "destroyed", found.tab);
      found.tab.driver = undefined;
    },
    /** The tabs the agent's CDP connection drives: registered ones only. */
    tabs(key: string): BrowserTabs {
      const chat = () => {
        const current = chats.get(key);

        if (!current) throw new Error("This chat has no browser");

        return current;
      };

      return {
        list: () => {
          const current = chats.get(key);

          return current
            ? current.tabs.filter((tab) => tab.driver).map((tab) => browserTab(key, current, tab))
            : [];
        },
        async create(url) {
          const id = await browsers.open(key, url);
          const found = find(key, id);

          if (!found) throw new Error("The tab closed");

          found.chat.agentTab = id;
          publish(key, found.chat);

          return browserTab(key, found.chat, found.tab);
        },
        close: (id) => browsers.close(key, id),
        activate(id) {
          const current = chat();

          if (current.agentTab !== id && current.tabs.some((tab) => tab.id === id)) {
            current.agentTab = id;
            publish(key, current);
          }
        },
        onChange(listener) {
          const current = chat();
          current.listeners.add(listener);

          return () => current.listeners.delete(listener);
        },
      };
    },
    /** The window's page went away, and every webview with it. */
    clear(keepTabs = false) {
      if (!keepTabs) saved.clear();

      if (chats.size) trace("clear", { chats: chats.size });

      for (const [key, chat] of chats) {
        if (keepTabs) saved.set(key, { state: snapshot(chat) });

        for (const tab of chat.tabs) {
          tab.registered?.reject(new Error("The window reloaded"));
          tab.registered = undefined;
          tell(key, chat, "destroyed", tab);
        }

        options.publish(key, null);
      }

      chats.clear();
    },
  };

  return browsers;
}

export type NativeBrowsers = ReturnType<typeof createNativeBrowsers>;
