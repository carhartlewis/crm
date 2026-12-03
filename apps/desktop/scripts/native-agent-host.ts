/* oxlint-disable promise/always-return, anti-slop/no-unknown-parameters -- a verification harness: it prints what it sees. */
/**
 * Electron half of `native-agent-check.ts`: the app's native browser modules as `main.ts` wires
 * them (hardened webviews in a guarded partition, `createNativeBrowsers`, `debuggerDriver`,
 * `cdpConnection`), with each CDP connection arriving over a loopback TCP socket, one message per
 * line, instead of the relay. The window plays the web app: it mounts and registers a webview for
 * each tab main publishes, and keeps the agent's tab composited.
 */
import { app, BrowserWindow, webContents, type WebContents } from "electron";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { readLines } from "@comp/core/browser-relay/sockets";
import { hardenWebview } from "../src/security.ts";
import { startNetworkGuard } from "../src/native-browser/guard.ts";
import { createNativeBrowsers, type TabDriver } from "../src/native-browser/host.ts";
import { cdpConnection, type CdpParams } from "../src/native-browser/cdp.ts";
import { lineTrace } from "../src/native-browser/trace.ts";
import {
  browserSession,
  debuggerDriver,
  guardBrowserPage,
  isBrowserPartition,
} from "../src/native-browser/electron.ts";

const partition = `persist:comp-browser-${randomBytes(8).toString("hex")}`;
const chat = "chat:session";
const say = (kind: string, value: unknown) => console.log(`${kind} ${JSON.stringify(value)}`);

/** The debugger before ADR 0050, for comparison: attached at registration, every command sent. */
function eagerDriver(contents: WebContents): TabDriver {
  const { debugger: cdp } = contents;

  if (!cdp.isAttached()) cdp.attach("1.3");

  return {
    url: () => contents.getURL(),
    title: () => contents.getTitle(),
    send: async (method, params) => Object(await cdp.sendCommand(method, params)),
    onEvent(listener) {
      const handler = (_event: unknown, method: string, params: CdpParams, sessionId?: string) => {
        if (!sessionId) listener(method, params);
      };

      cdp.on("message", handler);

      return () => void cdp.off("message", handler);
    },
  };
}

app.enableSandbox();

let window: BrowserWindow | undefined;

app.on("web-contents-created", (_event, contents) => {
  if (contents.getType() === "webview") {
    guardBrowserPage(contents, (url) => void browsers.open(chat, url).catch(() => undefined));
    contents.on("render-process-gone", (_e, details) => say("GONE", details));
    contents.debugger.on("detach", (_e, reason) => say("DETACH", reason));

    return;
  }

  contents.on("will-attach-webview", (event, webPreferences, params) => {
    if (
      !isBrowserPartition(params["partition"] ?? "") ||
      !hardenWebview({ webPreferences, params })
    )
      event.preventDefault();
  });
});

const mounted = new Set<string>();

async function mount(tab: string, url: string) {
  if (!window) return;

  const id = await window.webContents.executeJavaScript(`new Promise((resolve) => {
    const view = document.createElement("webview");
    view.dataset.tab = ${JSON.stringify(tab)};
    view.setAttribute("partition", ${JSON.stringify(partition)});
    view.setAttribute("allowpopups", "true");
    view.src = ${JSON.stringify(url || "about:blank")};
    view.addEventListener("dom-ready", () => resolve(view.getWebContentsId()), { once: true });
    document.body.append(view);
  })`);

  const contents = webContents.fromId(Number(id));

  if (!contents) throw new Error("Not a webview");

  // ZOOM=<factor>: Fit pane zooms the page; SCALE=<factor>: Desktop scales the element.
  if (process.env["ZOOM"]) contents.setZoomFactor(Number(process.env["ZOOM"]));

  if (process.env["SCALE"])
    await window.webContents.executeJavaScript(
      `document.querySelector('webview').style.cssText += ';transform:scale(${Number(process.env["SCALE"])});transform-origin:top left'`,
    );

  const changed = () => browsers.changed(chat, tab);

  contents.on("did-navigate", changed);
  contents.on("did-navigate-in-page", changed);
  contents.on("page-title-updated", changed);
  browsers.register(
    chat,
    tab,
    process.env["EAGER"]
      ? eagerDriver(contents)
      : debuggerDriver(
          contents,
          lineTrace((line) => console.log(line)),
        ),
  );
}

const browsers = createNativeBrowsers({
  publish(key, state) {
    for (const tab of state?.tabs ?? [])
      if (key === chat && !mounted.has(tab.id)) {
        mounted.add(tab.id);
        void mount(tab.id, tab.url).catch((error) => say("ERROR", String(error)));
      }
  },
  newId: () => randomBytes(16).toString("hex").toUpperCase(),
});

void app.whenReady().then(async () => {
  const guard = await startNetworkGuard();

  await browserSession(partition, guard.port);
  browsers.ensure(chat, partition);

  window = new BrowserWindow({
    width: 1100,
    height: 800,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });

  // COVERED=1: the agent's tab "working" as the app places it, behind the app's own page.
  const covered = process.env["COVERED"]
    ? "webview{z-index:-1;opacity:0.01}.app{position:fixed;inset:0;background:#000;z-index:0}"
    : "";

  // NO_POINTER=1: the webview with `pointer-events: none`, as the app sets on a tab the person
  // can't click.
  const noPointer = process.env["NO_POINTER"] ? "webview{pointer-events:none}" : "";

  await window.loadURL(
    `data:text/html,<style>body{margin:0}webview{position:fixed;inset:0;width:1000px;height:700px}${covered}${noPointer}</style><div class="app"></div>`,
  );
  // main.ts treats a main-frame navigation of the app window as the app reloading.
  window.webContents.on("did-start-navigation", (details) => {
    say("HOST_NAVIGATION", {
      url: details.url.slice(0, 80),
      isMainFrame: details.isMainFrame,
      isSameDocument: details.isSameDocument,
      frameIsHost: details.frame?.top === window?.webContents.mainFrame,
    });
  });

  const server = createServer((socket) => {
    const connection = cdpConnection(
      browsers.tabs(chat),
      (line) => {
        if (!socket.destroyed) socket.write(`${line}\n`);
      },
      { product: `Chrome/${process.versions.chrome}`, userAgent: "Mozilla/5.0" },
      () => browsers.userHasControl(chat),
    );

    readLines(socket, (line) => void connection.message(line));
    socket.once("close", () => connection.close());
  });

  server.listen(0, "127.0.0.1", () => say("READY", Object(server.address()).port));

  process.stdin.on("data", (data) => {
    if (String(data).includes("quit")) app.exit(0);
  });
});
