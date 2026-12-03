/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-known-value-widening, promise/always-return, no-await-in-loop -- a verification script: it collects untyped results to print, and runs Electron steps one after another. */
/**
 * What a chat browser's page sees of its browser (ADR 0049): the signals bot checks compare
 * against a real Chrome, read from inside a hardened webview in its partition, behind the network
 * guard, then a Cloudflare Turnstile demo, with or without the agent's debugger attached.
 *
 *   bun build scripts/native-fingerprint.ts --target node --format cjs --external electron --outfile <tmp>/fingerprint.cjs
 *   env -u ELECTRON_RUN_AS_NODE bunx electron <tmp>/fingerprint.cjs [--agent]
 *
 * `--agent` attaches the debugger and enables what agent-browser enables, through the relay.
 */
import { app, BrowserWindow, webContents, type WebContents } from "electron";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hardenWebview } from "../src/security.ts";
import { startNetworkGuard } from "../src/native-browser/guard.ts";
import {
  browserSession,
  debuggerDriver,
  guardBrowserPage,
} from "../src/native-browser/electron.ts";
import { cdpConnection } from "../src/native-browser/cdp.ts";

const partition = `persist:comp-browser-${Date.now().toString(16).padStart(16, "0")}`;
const agent = process.argv.includes("--agent");
const results: Record<string, unknown> = { agent };

app.enableSandbox();

app.on("web-contents-created", (_event, contents) => {
  if (contents.getType() === "webview") guardBrowserPage(contents, () => undefined);

  contents.on("will-attach-webview", (event, webPreferences, params) => {
    if (!hardenWebview({ webPreferences, params })) event.preventDefault();
  });
});

const finish = (code: number) => {
  console.log(JSON.stringify(results, null, 2));
  app.exit(code);
};

setTimeout(() => {
  results["timedOut"] = true;
  finish(1);
}, 90_000);

const PROBE = `(async () => {
  const query = async (name) => {
    try { return (await navigator.permissions.query({ name })).state } catch (e) { return "error: " + e.message }
  };
  const worker = await new Promise((resolve) => {
    const source = "postMessage([navigator.userAgent, navigator.userAgentData && navigator.userAgentData.brands.map(b => b.brand + '/' + b.version).join(', '), navigator.languages.join(',')])";
    const w = new Worker(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
    w.onmessage = (e) => resolve(e.data);
    w.onerror = (e) => resolve("error: " + e.message);
  });
  const gl = document.createElement("canvas").getContext("webgl");
  const debug = gl && gl.getExtension("WEBGL_debug_renderer_info");
  const high = navigator.userAgentData
    ? await navigator.userAgentData.getHighEntropyValues(["platform", "platformVersion", "architecture", "model", "uaFullVersion", "fullVersionList"])
    : null;
  const devices = await navigator.mediaDevices?.enumerateDevices().then((d) => d.map((x) => x.kind)).catch((e) => "error: " + e.message);
  return {
    userAgent: navigator.userAgent,
    appVersion: navigator.appVersion,
    brands: navigator.userAgentData?.brands.map((b) => b.brand + "/" + b.version).join(", "),
    highEntropy: high && { platform: high.platform, platformVersion: high.platformVersion, architecture: high.architecture, fullVersionList: high.fullVersionList.map((b) => b.brand + "/" + b.version).join(", ") },
    worker,
    webdriver: navigator.webdriver,
    chrome: typeof window.chrome === "object" ? Object.keys(window.chrome).join(",") || "{}" : typeof window.chrome,
    plugins: navigator.plugins.length,
    mimeTypes: navigator.mimeTypes.length,
    pdfViewerEnabled: navigator.pdfViewerEnabled,
    languages: navigator.languages.join(","),
    notification: typeof Notification === "function" ? Notification.permission : "none",
    permissions: {
      notifications: await query("notifications"),
      geolocation: await query("geolocation"),
      camera: await query("camera"),
      microphone: await query("microphone"),
      "clipboard-read": await query("clipboard-read"),
      "clipboard-write": await query("clipboard-write"),
      accelerometer: await query("accelerometer"),
      "background-sync": await query("background-sync"),
      midi: await query("midi"),
      "persistent-storage": await query("persistent-storage"),
    },
    window: { inner: innerWidth + "x" + innerHeight, outer: outerWidth + "x" + outerHeight, screen: screen.width + "x" + screen.height, avail: screen.availWidth + "x" + screen.availHeight, screenXY: screenX + "," + screenY, dpr: devicePixelRatio },
    focus: document.hasFocus(),
    visibility: document.visibilityState,
    webgl: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) + " / " + gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : "none",
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemory: navigator.deviceMemory,
    devices,
    voices: speechSynthesis.getVoices().length,
    connection: navigator.connection ? navigator.connection.effectiveType : "none",
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    historyLength: history.length,
    isSecureContext,
  };
})()`;

async function load(guest: WebContents, url: string) {
  const loaded = new Promise((resolve) => guest.once("did-finish-load", resolve));

  void guest.loadURL(url).catch(() => undefined);
  await loaded;
}

void app.whenReady().then(async () => {
  const guard = await startNetworkGuard();
  await browserSession(partition, guard.port);

  const window = new BrowserWindow({
    width: 1280,
    height: 860,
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
    `data:text/html,<body style="margin:0"><webview partition="${partition}" src="https://example.com/" style="width:100vw;height:100vh"></webview>`,
  );

  const guest = webContents.fromId(await attached);

  if (!guest) return finish(1);

  await new Promise((resolve) => guest.once("did-finish-load", resolve));

  if (agent) {
    // As the agent's CDP connection drives a tab: agent-browser's setup, through the relay.
    const tab = {
      id: "tab",
      url: () => guest.getURL(),
      title: () => guest.getTitle(),
      ...debuggerDriver(guest),
    };

    let sessionId = "";

    const connection = cdpConnection(
      {
        list: () => [tab],
        create: async () => tab,
        close() {},
        activate() {},
        onChange: () => () => undefined,
      },
      (line) => {
        const reply = JSON.parse(line);

        if (reply.id === 1) sessionId = reply.result.sessionId;
      },
      { product: "Chrome", userAgent: "" },
    );

    await connection.message(
      JSON.stringify({ id: 1, method: "Target.attachToTarget", params: { targetId: "tab" } }),
    );
    let id = 2;

    for (const method of [
      "Page.enable",
      "Runtime.enable",
      "Network.enable",
      "DOM.enable",
      "Accessibility.enable",
    ])
      await connection.message(JSON.stringify({ id: id++, method, sessionId }));

    // A read: the debugger attaches, as when the agent snapshots the page.
    await connection.message(
      JSON.stringify({
        id: id++,
        method: "Runtime.evaluate",
        params: { expression: "1" },
        sessionId,
      }),
    );
    results["debuggerAttached"] = guest.debugger.isAttached();
  }

  results["page"] = await guest.executeJavaScript(PROBE);
  results["headers"] = await load(guest, "https://httpbin.org/headers").then(() =>
    guest
      .executeJavaScript("JSON.parse(document.body.innerText).headers")
      .catch(() => "unavailable"),
  );

  // The hints a request carries must say what the page says.
  const page = Object(results["page"]);
  const headers = Object(results["headers"]);

  const quotedBrands = String(page.brands)
    .split(", ")
    .map((each) => each.replace(/^(.*)\/(\d+)$/, '"$1";v="$2"'))
    .join(", ");

  results["hintsMatchPage"] = {
    brands: headers["Sec-Ch-Ua"] === quotedBrands,
    platform: headers["Sec-Ch-Ua-Platform"] === `"${page.highEntropy?.platform}"`,
    mobile: headers["Sec-Ch-Ua-Mobile"] === "?0",
  };

  // A site that asks for high-entropy hints gets the page's own values.
  results["requestedHints"] = await load(
    guest,
    "https://httpbin.org/response-headers?Accept-CH=Sec-CH-UA-Platform-Version,Sec-CH-UA-Arch,Sec-CH-UA-Full-Version-List",
  )
    .then(() => load(guest, "https://httpbin.org/headers"))
    .then(() => guest.executeJavaScript("JSON.parse(document.body.innerText).headers"))
    .then((sent) => ({
      platformVersion:
        sent["Sec-Ch-Ua-Platform-Version"] === `"${page.highEntropy?.platformVersion}"`,
      arch: sent["Sec-Ch-Ua-Arch"] === `"${page.highEntropy?.architecture}"`,
      fullVersionList:
        sent["Sec-Ch-Ua-Full-Version-List"] ===
        String(page.highEntropy?.fullVersionList)
          .split(", ")
          .map((each) => each.replace(/^(.*)\/([\d.]+)$/, '"$1";v="$2"'))
          .join(", "),
    }))
    .catch((error: Error) => error.message);

  // Cloudflare's own Turnstile demo, with its managed (non-interactive when trusted) key.
  await load(guest, "https://demo.turnstile.workers.dev/");
  let token = "";

  for (let waited = 0; waited < 30_000 && !token; waited += 500) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    token = await guest
      .executeJavaScript(`document.querySelector('[name="cf-turnstile-response"]')?.value ?? ""`)
      .catch(() => "");
  }

  results["turnstile"] = token ? "passed" : "no token";

  if (!token)
    results["turnstileText"] = await guest
      .executeJavaScript("document.body.innerText.slice(0, 300)")
      .catch(() => "");

  // Pages behind a stricter challenge: `--url=<page>` (repeatable). Each gets 25 s to clear it.
  for (const arg of process.argv.filter((each) => each.startsWith("--url="))) {
    const url = arg.slice("--url=".length);

    await load(guest, url);
    await new Promise((resolve) => setTimeout(resolve, 25_000));
    results[url] = await guest
      .executeJavaScript(
        `({ title: document.title, challenged: Boolean(document.querySelector('iframe[src*="challenges.cloudflare.com"], #challenge-form, [name="cf-turnstile-response"], script[src*="/cdn-cgi/challenge-platform/"]')), text: document.body.innerText.replace(/\\s+/g, " ").slice(0, 160) })`,
      )
      .catch((error: Error) => error.message);

    const shots = process.argv
      .find((each) => each.startsWith("--shots="))
      ?.slice("--shots=".length);

    if (shots)
      await writeFile(
        join(shots, `${new URL(url).hostname}${agent ? "-agent" : ""}.png`),
        (await guest.capturePage()).toPNG(),
      );
  }

  await guard.close();
  finish(0);
});
