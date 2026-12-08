import { randomBytes } from "node:crypto";
import { Option, Schema } from "effect";
import { NATIVE_HOLD_WAIT_MS } from "./hold.ts";
import { type DecodePng, joinTiles, type Rect, screenshotTiles } from "./screenshot-tiles.ts";

/** One tab of a chat's native browser, as the CDP relay drives it: a webview's debugger. */
export interface BrowserTab {
  readonly id: string;
  url(): string;
  title(): string;
  /** Sends a page-level CDP command to the tab's debugger. */
  send(method: string, params: CdpParams | undefined): Promise<CdpParams>;
  /** Calls `listener` with the debugger's events until the returned function is called. */
  onEvent(listener: (method: string, params: CdpParams) => void): () => void;
  /** Detaches the tab's debugger until the next command (ADR 0050). */
  release?(): void;
}

/** A CDP message's params or result: a JSON object. */
export const CdpParams = Schema.Record(Schema.String, Schema.Json);

export type CdpParams = typeof CdpParams.Type;

/** A message this relay sends the driver. */
type CdpReply = { [key: string]: Schema.Json };

/** One command from the driver. */
const CdpCommand = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Number.check(Schema.isInt()),
    method: Schema.String,
    params: Schema.optional(CdpParams),
    sessionId: Schema.optional(Schema.String),
  }),
);

const decodeCommand = Schema.decodeUnknownOption(CdpCommand);

/** The fields of browser-level params the relay reads. */
const TargetParams = Schema.Struct({
  targetId: Schema.optional(Schema.String),
  sessionId: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  discover: Schema.optional(Schema.Boolean),
});

const decodeTargetParams = (params: CdpParams) =>
  Option.getOrElse(Schema.decodeUnknownOption(TargetParams)(params), () => ({}));

/** A chat's tabs, and the browser-level actions the agent may take on them. */
export interface BrowserTabs {
  list(): readonly BrowserTab[];
  /** Opens a tab (the web app mounts its webview) and resolves once it can be driven. */
  create(url: string): Promise<BrowserTab>;
  close(id: string): void;
  activate(id: string): void;
  /** Calls `listener` when a tab opens, navigates or closes; returns the unsubscribe. */
  onChange(
    listener: (change: "created" | "changed" | "destroyed", tab: BrowserTab) => void,
  ): () => void;
}

/** Browser-level methods the relay answers itself; anything else outside a session is refused. */
const BROWSER_METHODS = new Set([
  "Browser.getVersion",
  "Target.setDiscoverTargets",
  "Target.getTargets",
  "Target.attachToTarget",
  "Target.detachFromTarget",
  "Target.createTarget",
  "Target.closeTarget",
  "Target.activateTarget",
  "Target.getTargetInfo",
  "Target.setAutoAttach",
]);

/**
 * Never available to the agent: saving downloads or reading files on the person's machine, and
 * reaching past the tab to the browser or other targets.
 */
const REFUSED = new Set([
  "Browser.setDownloadBehavior",
  "Page.setDownloadBehavior",
  "DOM.setFileInputFiles",
  "Page.setInterceptFileChooserDialog",
  "Target.exposeDevToolsProtocol",
  "Target.attachToBrowserTarget",
  "Target.createBrowserContext",
  "Target.disposeBrowserContext",
  "Browser.close",
  "Browser.crash",
  "Storage.getCookies",
  "Network.getAllCookies",
  "SystemInfo.getProcessInfo",
  "Tracing.start",
  "IO.read",
]);

/**
 * Page-level methods with nothing to do for a webview: child targets aren't exposed, and the page
 * lays out at the size the person's pane gives it, never one the agent emulates.
 */
const SESSION_NO_OPS = new Set([
  "Target.setAutoAttach",
  "Target.setDiscoverTargets",
  "Emulation.setDeviceMetricsOverride",
  "Emulation.clearDeviceMetricsOverride",
  "Emulation.setVisibleSize",
  "Browser.setWindowBounds",
]);

/** The width a screenshot lays the page out at, whatever the person's pane is (ADR 0058). */
export const CAPTURE_WIDTH = 1440;

/** The shortest window a widened screenshot lays out in. */
const CAPTURE_MIN_HEIGHT = 900;

/** How long a page gets to lay out again at the capture width (resize handlers, media queries). */
export const CAPTURE_SETTLE_MS = 400;

const LayoutMetrics = Schema.Struct({
  cssLayoutViewport: Schema.Struct({ clientWidth: Schema.Number, clientHeight: Schema.Number }),
  cssContentSize: Schema.Struct({ width: Schema.Number, height: Schema.Number }),
});

const decodeLayoutMetrics = Schema.decodeUnknownOption(LayoutMetrics);

async function layoutOf(tab: BrowserTab) {
  return Option.getOrNull(decodeLayoutMetrics(await tab.send("Page.getLayoutMetrics", undefined)));
}

/** The clip a driver's screenshot asks for, in CSS pixels. */
const Clip = Schema.Struct({
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
  scale: Schema.optional(Schema.Number),
});

const decodeClip = Schema.decodeUnknownOption(Clip);

/** An area of the page to capture, at a zoom (`scale`, as a CDP clip has it). */
type ShotArea = Rect & { readonly scale: number };

export interface ScreenshotOptions {
  /** Waits while the page lays out again at the capture width. */
  readonly settle?: () => Promise<void>;
  /**
   * Decodes one part of a screenshot that is larger than the tab's view, so the parts can be
   * joined. Without it a screenshot is one capture: that is correct for a top-level page (a
   * window, or Chrome), but not for a webview (`screenshotTiles`).
   */
  readonly decodePng?: DecodePng | undefined;
  /**
   * Holds the person's view of the tab still while the page lays out at the capture width, and
   * resolves with the release (ADR 0065). The shot waits for it at most `NATIVE_HOLD_WAIT_MS`.
   */
  readonly hold?: ((tabId: string) => Promise<() => void>) | undefined;
}

const settleAtCaptureWidth = () => new Promise<void>((done) => setTimeout(done, CAPTURE_SETTLE_MS));

/**
 * Holds the person's view of `tabId` and returns its release. It waits for the hold at most
 * `NATIVE_HOLD_WAIT_MS`; a hold that comes later is released as soon as it comes, if the shot is
 * done by then. A hold that fails holds nothing.
 */
async function heldView(hold: ScreenshotOptions["hold"], tabId: string) {
  if (!hold) return () => undefined;

  let release: (() => void) | undefined;
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const held = (async () => {
    const answer = await hold(tabId).catch(() => () => undefined);

    if (done) answer();
    else release = answer;
  })();

  await Promise.race([
    held,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, NATIVE_HOLD_WAIT_MS);
    }),
  ]);
  clearTimeout(timer);

  return () => {
    done = true;
    release?.();
  };
}

/**
 * Captures `area` through the tab's debugger in parts no larger than `view`, the size the tab
 * really shows, and joins the parts into one PNG (`screenshotTiles` says why). An area that fits
 * the view, or a tab without a decoder, is one capture.
 */
async function capturedInParts(
  tab: BrowserTab,
  params: CdpParams,
  area: ShotArea,
  view: { width: number; height: number },
  decodePng: DecodePng | undefined,
): Promise<CdpParams> {
  const scale = area.scale > 0 ? area.scale : 1;

  const rows = decodePng
    ? screenshotTiles(area, { width: view.width / scale, height: view.height / scale })
    : [[area]];

  const shot = (part: Rect) =>
    tab.send("Page.captureScreenshot", {
      ...params,
      clip: { x: part.x, y: part.y, width: part.width, height: part.height, scale },
    });

  const [first] = rows;

  if (!decodePng || (rows.length === 1 && first?.length === 1)) return shot(first?.[0] ?? area);

  const parts: Uint8Array[][] = [];

  for (const row of rows) {
    const pngs: Uint8Array[] = [];

    for (const part of row) {
      // oxlint-disable-next-line no-await-in-loop -- one tab paints one part at a time.
      const { data } = await shot(part);

      pngs.push(Uint8Array.fromBase64(String(data ?? "")));
    }

    parts.push(pngs);
  }

  return { data: (await joinTiles(parts, decodePng)).toBase64() };
}

/**
 * A screenshot at a desktop width: a pane narrower than `CAPTURE_WIDTH` shows a page's compact
 * layout (Google Admin drops its columns), which is weaker evidence and not what an auditor
 * sees. The page is laid out at `CAPTURE_WIDTH` for the shot, then goes back to the pane's size;
 * a full-page shot takes the whole height at that width.
 *
 * The tab still paints only its pane's area, so a shot larger than the pane is captured in parts
 * that each fit the pane, and the parts are joined (`capturedInParts`). A pane at least
 * `CAPTURE_WIDTH` wide keeps the shot the driver asked for, in parts when it is taller than the
 * pane.
 *
 * While the layout is at the capture width, the person's view of the tab is held still
 * (`options.hold`, ADR 0065): they see the page as it was, not the reflow and the snap back.
 */
export async function wideScreenshot(
  tab: BrowserTab,
  params: CdpParams,
  options: ScreenshotOptions = {},
) {
  const { settle = settleAtCaptureWidth, decodePng, hold } = options;
  const before = await layoutOf(tab);

  if (!before) return tab.send("Page.captureScreenshot", params);

  // The size the tab really shows, before any override: no single capture can be larger.
  const view = {
    width: before.cssLayoutViewport.clientWidth,
    height: before.cssLayoutViewport.clientHeight,
  };

  const full = params["captureBeyondViewport"] === true;

  if (view.width >= CAPTURE_WIDTH) {
    const clip = Option.getOrNull(decodeClip(params["clip"]));

    // A full-page shot without a clip asks for the whole page; a viewport shot fits the view.
    const area: ShotArea | null = clip
      ? { ...clip, scale: clip.scale ?? 1 }
      : full
        ? { x: 0, y: 0, ...before.cssContentSize, scale: 1 }
        : null;

    return area
      ? capturedInParts(tab, params, area, view, decodePng)
      : tab.send("Page.captureScreenshot", params);
  }

  const height = Math.max(Math.round(view.height), CAPTURE_MIN_HEIGHT);
  const release = await heldView(hold, tab.id);

  try {
    await tab.send("Emulation.setDeviceMetricsOverride", {
      width: CAPTURE_WIDTH,
      height,
      deviceScaleFactor: 0,
      mobile: false,
    });
    await settle();

    const after = await layoutOf(tab);
    const shotHeight = full && after ? Math.ceil(after.cssContentSize.height) : height;

    return await capturedInParts(
      tab,
      { ...params, captureBeyondViewport: full },
      { x: 0, y: 0, width: CAPTURE_WIDTH, height: shotHeight, scale: 1 },
      view,
      decodePng,
    );
  } finally {
    await tab.send("Emulation.clearDeviceMetricsOverride", undefined).catch(() => undefined);
    release();
  }
}

/**
 * One CDP connection from the agent's browser driver (agent-browser over the relay, ADR 0049),
 * acting as a browser whose pages are a chat's webviews, as T3 Code's `CdpRelay` does. It answers
 * the browser-level methods agent-browser uses (`Browser.getVersion`, `Target.*` with flat
 * sessions) and passes page-level methods to the tab's debugger. Nothing else leaves: no browser
 * contexts, no closing the browser, no other chat's tabs.
 */
export function cdpConnection(
  tabs: BrowserTabs,
  send: (message: string) => void,
  version: { product: string; userAgent: string },
  options: Pick<ScreenshotOptions, "decodePng" | "hold"> = {},
) {
  const sessions = new Map<string, { tab: BrowserTab; stop: () => void }>();
  let discovering = false;
  let closed = false;

  const reply = (value: CdpReply) => {
    if (!closed) send(JSON.stringify(value));
  };

  const find = (id: string | undefined) => tabs.list().find((tab) => tab.id === id);

  const targetInfo = (tab: BrowserTab) => ({
    targetId: tab.id,
    type: "page",
    title: tab.title(),
    url: tab.url(),
    attached: [...sessions.values()].some((session) => session.tab.id === tab.id),
    canAccessOpener: false,
    browserContextId: "comp",
  });

  const stopChanges = tabs.onChange((change, tab) => {
    if (change === "destroyed") {
      for (const [sessionId, session] of sessions)
        if (session.tab.id === tab.id) {
          session.stop();
          sessions.delete(sessionId);
          reply({ method: "Target.detachedFromTarget", params: { sessionId, targetId: tab.id } });
        }

      if (discovering) reply({ method: "Target.targetDestroyed", params: { targetId: tab.id } });

      return;
    }

    if (discovering)
      reply({
        method: change === "created" ? "Target.targetCreated" : "Target.targetInfoChanged",
        params: { targetInfo: targetInfo(tab) },
      });
  });

  function attach(tab: BrowserTab) {
    const sessionId = randomBytes(16).toString("hex").toUpperCase();
    const stop = tab.onEvent((method, params) => reply({ method, params, sessionId }));
    sessions.set(sessionId, { tab, stop });
    reply({
      method: "Target.attachedToTarget",
      params: { sessionId, targetInfo: targetInfo(tab), waitingForDebugger: false },
    });

    return sessionId;
  }

  /** Tabs to show the driver: at least one, so a fresh browser has a page to drive. */
  async function current() {
    const list = tabs.list();

    return list.length ? list : [await tabs.create("about:blank")];
  }

  async function browserMethod(method: string, raw: CdpParams): Promise<CdpReply> {
    const params: typeof TargetParams.Type = decodeTargetParams(raw);

    switch (method) {
      case "Browser.getVersion":
        return { protocolVersion: "1.3", ...version, jsVersion: "", revision: "" };

      case "Target.setDiscoverTargets": {
        discovering = params.discover === true;

        if (discovering)
          for (const tab of await current())
            reply({ method: "Target.targetCreated", params: { targetInfo: targetInfo(tab) } });

        return {};
      }

      case "Target.getTargets":
        return { targetInfos: (await current()).map(targetInfo) };

      case "Target.getTargetInfo": {
        const tab = find(params.targetId) ?? tabs.list()[0];

        if (!tab) throw new Error("No such target");

        return { targetInfo: targetInfo(tab) };
      }

      case "Target.attachToTarget": {
        const tab = find(params.targetId);

        if (!tab) throw new Error("No such target");

        return { sessionId: attach(tab) };
      }

      case "Target.detachFromTarget": {
        const sessionId = params.sessionId ?? "";

        sessions.get(sessionId)?.stop();
        sessions.delete(sessionId);

        return {};
      }

      case "Target.createTarget": {
        const tab = await tabs.create(params.url || "about:blank");

        return { targetId: tab.id };
      }

      case "Target.closeTarget": {
        const tab = find(params.targetId);

        if (tab) tabs.close(tab.id);

        return { success: Boolean(tab) };
      }

      case "Target.activateTarget": {
        const tab = find(params.targetId);

        if (tab) tabs.activate(tab.id);

        return {};
      }

      default:
        // Target.setAutoAttach on the browser: child targets aren't exposed.
        return {};
    }
  }

  /** Handles one CDP message from the driver. */
  async function message(line: string) {
    const parsed = decodeCommand(line);

    if (Option.isNone(parsed)) return;

    const { id, method, params = {}, sessionId } = parsed.value;

    try {
      if (REFUSED.has(method)) throw new Error(`${method} is not available`);

      if (!sessionId) {
        if (!BROWSER_METHODS.has(method)) throw new Error(`${method} is not available`);

        reply({ id, result: await browserMethod(method, params) });

        return;
      }

      const session = sessions.get(sessionId);

      if (!session) throw new Error("No such session");

      if (SESSION_NO_OPS.has(method)) {
        reply({ id, result: {}, sessionId });

        return;
      }

      const result =
        method === "Page.captureScreenshot"
          ? await wideScreenshot(session.tab, params, {
              decodePng: options.decodePng,
              hold: options.hold,
            })
          : await session.tab.send(method, params);

      reply({ id, result, sessionId });
    } catch (error) {
      const failure = {
        id,
        error: { code: -32000, message: error instanceof Error ? error.message : "Failed" },
      };

      reply(sessionId ? { ...failure, sessionId } : failure);
    }
  }

  return {
    message,
    close() {
      closed = true;
      stopChanges();

      // The agent's driver went away: its tabs go back to having no debugger.
      for (const session of sessions.values()) {
        session.stop();
        session.tab.release?.();
      }

      sessions.clear();
    },
  };
}
