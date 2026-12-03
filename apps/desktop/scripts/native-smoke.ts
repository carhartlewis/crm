/* oxlint-disable anti-slop/no-unsafe-dictionary-type, promise/always-return, promise/no-callback-in-promise -- a verification script: it collects untyped results to print, and chains Electron and CDP steps in order. */
/**
 * Electron smoke test for the native browser (ADR 0049): a window hosts a chat browser
 * `<webview>` in its partition, `will-attach-webview` hardens it, every request goes through the
 * network guard, and main drives the page through its debugger.
 *
 *   bun build scripts/native-smoke.ts --target node --format cjs --external electron --outfile <tmp>/smoke.cjs
 *   env -u ELECTRON_RUN_AS_NODE bunx electron <tmp>/smoke.cjs
 */
import { app, BrowserWindow, webContents } from "electron";
import { createServer } from "node:http";
import { hardenWebview } from "../src/security.ts";
import { startNetworkGuard } from "../src/native-browser/guard.ts";
import {
  browserSession,
  debuggerDriver,
  guardBrowserPage,
} from "../src/native-browser/electron.ts";

const partition = "persist:comp-browser-0123456789abcdef";
const results: Record<string, unknown> = {};

app.enableSandbox();

app.on("web-contents-created", (_event, contents) => {
  if (contents.getType() === "webview") guardBrowserPage(contents, () => undefined);

  contents.on("will-attach-webview", (event, webPreferences, params) => {
    params["preload"] = "file:///evil.js";
    webPreferences.nodeIntegration = true;

    if (!hardenWebview({ webPreferences, params })) event.preventDefault();

    results["hardened"] = {
      nodeIntegration: webPreferences.nodeIntegration,
      sandbox: webPreferences.sandbox,
      contextIsolation: webPreferences.contextIsolation,
      preload: params["preload"] ?? null,
    };
  });
});

const finish = (code: number) => {
  console.log(JSON.stringify(results, null, 2));
  app.exit(code);
};

setTimeout(() => {
  results["timedOut"] = true;
  finish(1);
}, 45_000);

void app.whenReady().then(async () => {
  // A private address: the guard must refuse it.
  const local = createServer((_request, response) => response.end("<title>Local</title>local"));
  await new Promise<void>((done) => local.listen(0, "127.0.0.1", () => done()));
  const localPort = Number(Object(local.address()).port);

  const guard = await startNetworkGuard();
  await browserSession(partition, guard.port);

  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });

  const attached = new Promise<number>((resolve) =>
    window.webContents.on("did-attach-webview", (_event, guest) => resolve(guest.id)),
  );

  await window.loadURL(
    `data:text/html,<webview id="w" partition="${partition}" src="https://example.com/" style="width:800px;height:600px"></webview>`,
  );

  const guest = webContents.fromId(await attached);

  if (!guest) return finish(1);

  await new Promise((resolve) => guest.once("did-finish-load", resolve));

  const driver = debuggerDriver(guest);

  const title = await driver.send("Runtime.evaluate", {
    expression: "document.title",
    returnByValue: true,
  });

  results["publicPage"] = { url: driver.url(), title: Object(title["result"])["value"] };

  const nodeVisible = await driver.send("Runtime.evaluate", {
    expression: "typeof require + ',' + typeof process",
    returnByValue: true,
  });

  results["nodeInPage"] = Object(nodeVisible["result"])["value"];
  results["userAgent"] = guest.getUserAgent().includes("Electron") ? "has Electron" : "Chrome only";

  const failed = new Promise<number>((resolve) =>
    guest.once("did-fail-load", (_event, code) => resolve(code)),
  );

  void guest.loadURL(`http://127.0.0.1:${localPort}/`).catch(() => undefined);
  results["privateAddressError"] = await Promise.race([
    failed,
    new Promise((r) => setTimeout(() => r("loaded"), 8000)),
  ]);

  const blocked = await driver
    .send("Runtime.evaluate", {
      expression: "location.href = 'file:///etc/hosts'",
      returnByValue: true,
    })
    .then(() => new Promise((r) => setTimeout(r, 500)))
    .then(() => driver.url());

  results["afterFileNavigation"] = blocked;

  local.close();
  await guard.close();
  finish(0);
});
