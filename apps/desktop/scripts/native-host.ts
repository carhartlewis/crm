/* oxlint-disable unicorn/consistent-function-scoping, promise/always-return, anti-slop/no-unknown-parameters, anti-slop/require-safety-comment-for-type-assertion -- a verification harness: it prints what it measures and reads numbers back from pages it wrote. */
/**
 * The desktop half of the native browser end-to-end check (ADR 0049), run by
 * `apps/agent/scripts/native-e2e.ts`. It wires the app's own modules as `main.ts` does: a relay
 * (`startBrowserRelay`) whose native streams reach `connectNativeStream`, tabs owned by
 * `createNativeBrowsers`, each a hardened `<webview>` in a chat browser partition behind the network
 * guard, driven through `debuggerDriver`. The window plays the web app: it mounts a webview for
 * each tab main publishes and registers it. Write `measure` on stdin for local input and tab
 * switch timings.
 */
import { app, BrowserWindow, session, webContents } from "electron";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { startBrowserRelay } from "../src/browser-relay.ts";
import { hardenWebview } from "../src/security.ts";
import { startNetworkGuard } from "../src/native-browser/guard.ts";
import { createNativeBrowsers } from "../src/native-browser/host.ts";
import { connectNativeStream } from "../src/native-browser/stream.ts";
import {
  browserSession,
  debuggerDriver,
  guardBrowserPage,
  isBrowserPartition,
} from "../src/native-browser/electron.ts";

const relayEndpoint = process.env["COMP_HARNESS_RELAY"] ?? "";
const partition = "persist:comp-browser-0123456789abcdef";
const chat = "chat:session";
const say = (kind: string, value: unknown) => console.log(`${kind} ${JSON.stringify(value)}`);

app.enableSandbox();

let window: BrowserWindow | undefined;
const pages = new Map<number, string>();

app.on("web-contents-created", (_event, contents) => {
  if (contents.getType() === "webview") {
    guardBrowserPage(contents, (url) => void browsers.open(chat, url).catch(() => undefined));

    return;
  }

  contents.on("will-attach-webview", (event, webPreferences, params) => {
    say("ATTACH", {
      host: contents === window?.webContents,
      partition: params["partition"],
      known: isBrowserPartition(params["partition"] ?? ""),
      src: params["src"],
    });

    if (
      contents !== window?.webContents ||
      !isBrowserPartition(params["partition"] ?? "") ||
      !hardenWebview({ webPreferences, params })
    )
      event.preventDefault();
  });
});

const mounted = new Set<string>();

/** What the web app's host does for a new tab: mount its webview, then register it with main. */
async function mount(tab: string, url: string) {
  if (!window) return;

  const id = await window.webContents.executeJavaScript(`new Promise((resolve) => {
    const wrapper = document.createElement("div");
    wrapper.className = "tab";
    wrapper.dataset.tab = ${JSON.stringify(tab)};
    const view = document.createElement("webview");
    view.setAttribute("partition", ${JSON.stringify(partition)});
    view.setAttribute("allowpopups", "true");
    view.src = ${JSON.stringify(url || "about:blank")};
    // As NativeBrowserHost: Electron gives the id from the first dom-ready.
    view.addEventListener("dom-ready", () => resolve(view.getWebContentsId()), { once: true });
    wrapper.append(view);
    document.body.append(wrapper);
  })`);

  const contents = webContents.fromId(Number(id));

  if (!contents || contents.getType() !== "webview") throw new Error("Not a webview");

  pages.set(contents.id, tab);

  const changed = () => browsers.changed(chat, tab);

  contents.on("did-navigate", changed);
  contents.on("did-navigate-in-page", changed);
  contents.on("page-title-updated", changed);
  browsers.register(chat, tab, debuggerDriver(contents));
}

const browsers = createNativeBrowsers({
  publish(key, state) {
    for (const tab of state?.tabs ?? [])
      if (key === chat && !mounted.has(tab.id)) {
        mounted.add(tab.id);
        void mount(tab.id, tab.url)
          .then(place)
          .catch((error) => say("ERROR", String(error)));
      }

    place();
  },
  newId: () => randomBytes(16).toString("hex").toUpperCase(),
});

const setOwner = browsers.setOwner;

browsers.setOwner = (key, owner) => {
  say("OWNER", owner);
  setOwner(key, owner);
};

/** The tab the "pane" shows; none until `measure`, as with the Browser pane closed. */
let shownTab: string | undefined;

/**
 * Places tabs by the web app's rule (`tabPlacement` in apps/web `lib/native-browser.ts`): the shown
 * tab in the slot, the agent's tab working behind the app at opacity 0.01 so it keeps
 * compositing, the rest parked off-window.
 */
const placeScript = () => {
  const tabs = browsers.snapshot(chat)?.tabs ?? [];

  const placements = Object.fromEntries(
    tabs.map((tab) => [tab.id, tab.id === shownTab ? "shown" : tab.agent ? "working" : "parked"]),
  );

  return `(() => {
    const placements = ${JSON.stringify(placements)};
    const styles = {
      shown: { left: "0px", top: "0px", opacity: "1", zIndex: "30" },
      working: { left: "0px", top: "0px", opacity: "0.01", zIndex: "-1" },
      parked: { left: "-100000px", top: "-100000px", opacity: "1", zIndex: "-1" },
    };
    for (const wrapper of document.querySelectorAll(".tab"))
      Object.assign(wrapper.style, styles[placements[wrapper.dataset.tab] ?? "parked"]);
  })()`;
};

const place = () =>
  void window?.webContents.executeJavaScript(placeScript()).catch(() => undefined);

/** Local timings: a person's click to the next painted frame, and a tab switch to its paint. */
async function measure() {
  const tabs = browsers.snapshot(chat)?.tabs ?? [];
  const first = tabs[0];
  const contents = [...pages].find(([, tab]) => tab === first?.id)?.[0];
  const guest = contents === undefined ? undefined : webContents.fromId(contents);

  if (!guest || !window || !first)
    return { error: "no tab", tabs, pages: [...pages], mounted: [...mounted] };

  // The person opens the pane on the first tab.
  shownTab = first.id;
  await window.webContents.executeJavaScript(placeScript());

  // The person's click goes straight to the page; the page records when the next frame painted.
  await guest.executeJavaScript(`(() => {
    document.body.innerHTML = '<button id="b" style="position:fixed;left:0;top:0;width:200px;height:100px">Tap</button>';
    window.__paint = [];
    document.getElementById("b").addEventListener("mousedown", (event) => {
      const start = performance.now();
      event.target.textContent = "Tapped " + start;
      requestAnimationFrame(() => requestAnimationFrame(() => window.__paint.push(performance.now() - start)));
    });
  })()`);

  const clicks: number[] = [];

  for (let index = 0; index < 10; index++) {
    const started = performance.now();

    guest.sendInputEvent({ type: "mouseDown", x: 50, y: 50, button: "left", clickCount: 1 });
    guest.sendInputEvent({ type: "mouseUp", x: 50, y: 50, button: "left", clickCount: 1 });

    // oxlint-disable-next-line no-await-in-loop -- one click at a time
    await guest.executeJavaScript(
      `new Promise((resolve) => { const wait = () => window.__paint.length > ${index} ? resolve() : setTimeout(wait, 1); wait(); })`,
    );
    clicks.push(performance.now() - started);
  }

  const inPage = (await guest.executeJavaScript("window.__paint")) as number[];

  // Tab switches: a placement change in the host page, then two frames.
  const switches: number[] = [];

  for (let index = 0; index < 10; index++) {
    const tab = tabs[index % tabs.length];

    if (!tab) break;

    shownTab = tab.id;

    // oxlint-disable-next-line no-await-in-loop -- one switch at a time
    const ms = await window.webContents.executeJavaScript(`new Promise((resolve) => {
      const start = performance.now();
      ${placeScript()};
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - start)));
    })`);

    switches.push(Number(ms));
  }

  const median = (values: number[]) =>
    values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];

  return {
    tabs: tabs.map((tab) => ({ title: tab.title, url: tab.url, agent: tab.agent })),
    personClickToPaintMs: {
      median: Math.round(median(clicks) ?? 0),
      inPageMedian: Math.round(median(inPage) ?? 0),
    },
    tabSwitchToPaintMs: {
      median: Math.round(median(switches) ?? 0),
      all: switches.map(Math.round),
    },
    webviewReloadsOnSwitch: false,
  };
}

void app.whenReady().then(async () => {
  const guard = await startNetworkGuard();

  await browserSession(partition, guard.port);
  browsers.ensure(chat, partition);

  window = new BrowserWindow({
    width: 1100,
    height: 800,
    show: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });

  await window.loadURL(
    "data:text/html,<style>body{margin:0}.tab{position:fixed;left:-100000px;top:-100000px;width:1000px;height:700px}webview{width:1000px;height:700px}</style>",
  );

  const relay = startBrowserRelay(
    relayEndpoint,
    (url, init) => fetch(url, init),
    new AbortController().signal,
    undefined,
    undefined,
    undefined,
    null,
    (stream, port) =>
      connectNativeStream({
        browsers,
        chat,
        stream,
        port,
        version: { product: `Chrome/${process.versions.chrome}`, userAgent: "Mozilla/5.0" },
      }),
  );

  await relay.ready;
  say("READY", { chrome: process.versions.chrome });

  for await (const line of createInterface({ input: process.stdin })) {
    if (line === "measure") say("RESULT", await measure());

    if (line === "proxy") {
      const ses = session.fromPartition(partition);

      say("PROXY", {
        loopback: await ses.resolveProxy("http://127.0.0.1:4000/"),
        guests: [...pages.keys()].map((id) => webContents.fromId(id)?.session === ses),
      });
    }

    if (line === "quit") {
      await guard.close();
      app.exit(0);
    }
  }
});
