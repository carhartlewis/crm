/**
 * Renders the app's `NativeBrowserHost` and `NativePage` (ADR 0049) in Electron with a fake desktop
 * bridge, and checks what ticket 09 asks: every tab's `<webview>` mounts and registers once its
 * page is ready, the shown tab sits exactly over the pane's slot and follows it, the agent's tab
 * works behind the app, tab switches and closing the pane never reload a page, and a menu draws
 * over the page.
 *
 *   cd apps/web && bun scripts/native-host-check.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const work = mkdtempSync(join(tmpdir(), "native-host-check-"));

const build = await Bun.build({
  entrypoints: [new URL("native-host-check-page.tsx", import.meta.url).pathname],
  target: "browser",
  format: "esm",
  define: { "process.env.NODE_ENV": '"development"' },
});

const [bundle] = build.outputs;

if (!build.success || !bundle) throw new Error(build.logs.join("\n"));

const script = await bundle.text();

// Tailwind's classes the host and slot use, so the check doesn't need the app's CSS build.
const css = `body{margin:0;background:#fff}.contents{display:contents}.fixed{position:fixed}
.absolute{position:absolute}.relative{position:relative}.overflow-hidden{overflow:hidden}
.flex{display:flex}.flex-1{flex:1 1 0%}.min-h-0{min-height:0}.top-0{top:0}.left-0{left:0}`;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const url = new URL(request.url);

    if (url.pathname === "/page.js")
      return new Response(script, { headers: { "content-type": "text/javascript" } });

    if (url.pathname === "/color")
      return new Response(
        `<title>${url.searchParams.get("c")}</title><body style="margin:0;background:${url.searchParams.get("c")}"></body>`,
        { headers: { "content-type": "text/html" } },
      );

    return new Response(
      `<style>${css}</style><div id="app"></div><div id="host"></div><script type="module" src="/page.js"></script>`,
      { headers: { "content-type": "text/html" } },
    );
  },
});

const main = `
const { app, BrowserWindow, webContents } = require("electron");
const say = (kind, value) => console.log(kind + " " + JSON.stringify(value));
const loads = new Map();
const destroyed = [];
app.enableSandbox();
app.on("web-contents-created", (_e, contents) => {
  if (contents.getType() === "webview") {
    contents.on("did-start-navigation", (details) => {
      if (details.isMainFrame) loads.set(contents.id, (loads.get(contents.id) ?? 0) + 1);
    });
    contents.once("destroyed", () => destroyed.push(contents.id));
    return;
  }
  contents.on("will-attach-webview", (event, prefs, params) => {
    if (!String(params.partition).startsWith("persist:comp-browser-")) return event.preventDefault();
    delete prefs.preload; prefs.nodeIntegration = false; prefs.contextIsolation = true; prefs.sandbox = true;
  });
});
const frames = (win) => win.webContents.executeJavaScript("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 50))))");
async function pixel(win, x, y) {
  const image = await win.webContents.capturePage({ x, y, width: 1, height: 1 });
  const [b, g, r] = image.toBitmap();
  return r + "," + g + "," + b;
}
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1000, height: 700, show: true, useContentSize: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: true } });
  await win.loadURL(process.env.CHECK_URL);
  const read = () => win.webContents.executeJavaScript("window.__check.read()");
  const set = (value) => win.webContents.executeJavaScript("window.__check.set(" + JSON.stringify(value) + ")").then(() => frames(win));
  const result = {};
  let state;
  for (let i = 0; i < 150; i++) { state = await read(); if (state.registered.length >= 3) break; await new Promise(r => setTimeout(r, 100)); }
  await frames(win);
  state = await read();
  result.mounted = { webviews: state.webviews, registered: state.registered,
    idsAreGuests: state.registered.every(({ id }) => webContents.fromId(id)?.getType() === "webview") };
  result.initial = { slot: state.slot, tabs: state.tabs, centre: await pixel(win, 500, 300) };
  const loadsAfterStart = Object.fromEntries(loads);

  await set({ menu: true });
  result.menuOverPage = await pixel(win, 260, 160);
  await set({ menu: false });

  const t0 = Date.now();
  await set({ tab: "C" });
  result.switchToC = { ms: Date.now() - t0, tabs: (await read()).tabs, centre: await pixel(win, 500, 300) };

  await set({ rect: { left: 100, top: 200, width: 500, height: 300 } });
  state = await read();
  result.slotMoved = { slot: state.slot, shown: state.tabs.C, centre: await pixel(win, 350, 350) };

  await set({ open: false });
  state = await read();
  result.paneClosed = { webviews: state.webviews, tabs: state.tabs };

  await set({ open: true, tab: "A" });
  result.paneReopened = { shown: (await read()).tabs.A, centre: await pixel(win, 350, 350) };

  result.reloads = { atStart: loadsAfterStart, atEnd: Object.fromEntries(loads), destroyed };
  say("RESULT", result);
  app.exit(0);
});
setTimeout(() => { say("RESULT", { timedOut: true }); app.exit(1); }, 60000);
`;

const mainPath = join(work, "main.cjs");

await Bun.write(mainPath, main);

const env = { ...process.env, CHECK_URL: `http://127.0.0.1:${server.port}/` };

delete env["ELECTRON_RUN_AS_NODE"];

const electron = Bun.spawn(
  [new URL("../../desktop/node_modules/.bin/electron", import.meta.url).pathname, mainPath],
  { env, stdout: "pipe", stderr: "ignore" },
);

const output = await new Response(electron.stdout).text();

await electron.exited;

server.stop(true);

rmSync(work, { recursive: true, force: true });

const line = output.split("\n").find((each) => each.startsWith("RESULT "));

console.log(line ? JSON.stringify(JSON.parse(line.slice(7)), null, 2) : output);
