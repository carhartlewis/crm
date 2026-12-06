import { nativeImage, session, type Session, type WebContents } from "electron";
import { allowsBrowserPermission, browserUserAgent, isBrowsable } from "../security.ts";
import { Option, Schema } from "effect";
import { CdpParams } from "./cdp.ts";
import { createClientHints } from "./client-hints.ts";
import { lazyDebugger } from "./debugger.ts";
import type { TabDriver } from "./host.ts";
import type { Bitmap } from "./screenshot-tiles.ts";
import { noTrace, type Trace } from "./trace.ts";

const decodeParams = (value: CdpParams) =>
  Option.getOrElse(Schema.decodeUnknownOption(CdpParams)(value), () => ({}));

/**
 * Decodes one part of a screenshot with Electron's image decoder, so `wideScreenshot` can join
 * the parts. `toBitmap` gives Skia's pixels: BGRA, alpha premultiplied.
 */
export function decodePng(png: Uint8Array): Bitmap {
  const image = nativeImage.createFromBuffer(Buffer.from(png));
  const { width, height } = image.getSize();

  return { width, height, bgra: image.toBitmap() };
}

/**
 * A webview's page as the agent drives it: its debugger, attached only while the agent works in
 * the tab (ADR 0049, ADR 0050). Events from child sessions (workers, iframes) stay here: only the
 * page's own target is exposed.
 */
export function debuggerDriver(contents: WebContents, trace: Trace = noTrace): TabDriver {
  const { debugger: cdp } = contents;
  const page = lazyDebugger(cdp);
  const id = contents.id;

  cdp.on("detach", (_event, reason) => trace("debugger.detach", { webContents: id, reason }));

  /** What a press lands on, as the page sees it: the element at the point, zoom and focus. */
  async function tracePress(params: CdpParams | undefined) {
    const x = Number(params?.["x"]);
    const y = Number(params?.["y"]);

    const at = await cdp
      .sendCommand("DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y) })
      .then((hit) => cdp.sendCommand("DOM.describeNode", { backendNodeId: hit.backendNodeId }))
      .then(({ node }) => {
        const attributes: string[] = node.attributes ?? [];

        const named = (name: string) => {
          const index = attributes.indexOf(name);

          return index % 2 === 0 ? attributes[index + 1] : undefined;
        };

        return [node.nodeName, named("aria-label"), named("class")?.slice(0, 60)]
          .filter(Boolean)
          .join(" ");
      })
      .catch((error: Error) => `hit test failed: ${error.message}`);

    trace("press", {
      webContents: id,
      x,
      y,
      at,
      zoom: contents.getZoomFactor(),
      focused: contents.isFocused(),
      url: contents.getURL().slice(0, 120),
    });
  }

  return {
    url: () => (contents.isDestroyed() ? "" : contents.getURL()),
    title: () => (contents.isDestroyed() ? "" : contents.getTitle()),
    async send(method, params) {
      if (contents.isDestroyed()) throw new Error("The tab closed");

      const wasAttached = cdp.isAttached();
      const pressing = method === "Input.dispatchMouseEvent" && params?.["type"] === "mousePressed";

      if (pressing && wasAttached) await tracePress(params);

      const result = decodeParams(await page.send(method, params));

      if (!wasAttached && cdp.isAttached()) trace("debugger.attach", { webContents: id, method });

      return result;
    },
    onEvent(listener) {
      // Electron's debugger event; its params are checked before they leave.
      const handler = (
        _event: Electron.Event,
        method: string,
        params: CdpParams,
        sessionId?: string,
      ) => {
        if (!sessionId) listener(method, decodeParams(params));
      };

      cdp.on("message", handler);

      return () => {
        cdp.off("message", handler);
      };
    },
    release() {
      if (!contents.isDestroyed()) page.release();
    },
  };
}

const configured = new Set<string>();

/** Whether main set up `partition` for a chat browser; webviews attach only to those. */
export const isBrowserPartition = (partition: string) => configured.has(partition);

/** The sessions of those partitions, so a window in one gets a browser page's guards. */
const browserSessions = new WeakSet<Session>();

/** Whether `ses` is a chat browser partition's session: a capture window's (ADR 0058). */
export const isBrowserSession = (ses: Session) => browserSessions.has(ses);

/** This machine as Chromium describes it in `navigator.userAgentData`. */
const identity = () => ({
  chromeVersion: process.versions.chrome,
  platform:
    process.platform === "darwin" ? "macOS" : process.platform === "win32" ? "Windows" : "Linux",
  platformVersion: process.getSystemVersion(),
  architecture: process.arch.startsWith("arm") ? "arm" : "x86",
});

/**
 * A chat browser partition's session (ADR 0049, ADR 0050): every request through the network
 * guard, Chrome's default permissions and no others, no downloads, and Chrome's user agent with
 * the client hints Chrome sends. Configured once per partition.
 */
export async function browserSession(partition: string, guardPort: number): Promise<Session> {
  const ses = session.fromPartition(partition);

  if (configured.has(partition)) return ses;

  configured.add(partition);
  browserSessions.add(ses);
  ses.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(allowsBrowserPermission(permission)),
  );
  ses.setPermissionCheckHandler((_contents, permission) => allowsBrowserPermission(permission));
  ses.setUserAgent(browserUserAgent(ses.getUserAgent()));

  const hints = createClientHints(identity());
  const secure = { urls: ["https://*/*", "wss://*/*"] };

  ses.webRequest.onBeforeSendHeaders(secure, (details, callback) =>
    callback({ requestHeaders: hints.headers(details.url, details.requestHeaders) }),
  );
  ses.webRequest.onHeadersReceived(secure, (details, callback) => {
    hints.received(details.url, details.resourceType, details.responseHeaders ?? {});
    callback({});
  });
  // Downloads would write to the person's disk on a page's say-so.
  ses.on("will-download", (event) => event.preventDefault());
  await ses.setProxy({
    proxyRules: `socks5://127.0.0.1:${guardPort}`,
    // Even loopback goes through the guard, which refuses it.
    proxyBypassRules: "<-loopback>",
  });

  return ses;
}

function block(event: { preventDefault(): void }, url: string) {
  if (!isBrowsable(url)) event.preventDefault();
}

/**
 * Guards for a chat browser's page: it may go anywhere on the web (through the guard), never to
 * `file:`, `chrome:` or app URLs; popups become tabs of the same chat; nothing opens a window.
 */
export function guardBrowserPage(contents: WebContents, openTab: (url: string) => void) {
  contents.setWindowOpenHandler(({ url }) => {
    if (isBrowsable(url)) openTab(url);

    return { action: "deny" };
  });

  contents.on("will-navigate", block);
  contents.on("will-redirect", block);
  contents.on("will-frame-navigate", (event) => {
    if (!isBrowsable(event.url)) event.preventDefault();
  });
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
}
