import {
  DESKTOP_IPC,
  DESKTOP_UPDATE_TRACKS,
  type DesktopHandoff,
  type DeviceChecksAccount,
} from "@comp/core/desktop";
import { parseBrowserCookies } from "@comp/core/browser";
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  screen,
  nativeTheme,
  safeStorage,
  session,
  shell,
  webContents,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  writeFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getCACertificates, setDefaultCACertificates } from "node:tls";
import { promisify } from "node:util";
import { createHaptics, nativeHaptics } from "./haptics.ts";
import { relayUnused, startBrowserRelay } from "./browser-relay.ts";
import {
  COOKIE_BROWSERS,
  cookieKey,
  cookieSites,
  cookiesFromRows,
  decodeChosenSites,
  decodeCookieRow,
  findCookieSource,
  type CookieBrowser,
  type CookieSource,
} from "./browser-cookies.ts";
import { Option } from "effect";
import { startLoopback } from "./loopback.ts";
import {
  createUpdates,
  parseSavedTrack,
  serializeTrack,
  updatesDisabledReason,
} from "./updates.ts";
import {
  allowsPermission,
  browserUserAgent,
  contentSecurityPolicy,
  hardenWebview,
  isAllowedExternal,
  isAppUrl,
  isTrustedSender,
} from "./security.ts";
import { createDeviceChecks } from "./device-checks/controller.ts";
import { API_ROUTES } from "./device-checks/shared/constants.ts";
import { createCaptureJobRunner, postCaptureResult } from "./native-browser/capture-jobs.ts";
import { createSigninNotices } from "./native-browser/signin-notices.ts";
import { windowCapture } from "./native-browser/capture-window.ts";
import { getCurrentOSVersion, getDeviceInfo } from "./device-checks/device-info.ts";
import { redeemEnrolment } from "./device-checks/enrolment.ts";
import { runAllChecks } from "./device-checks/checks/index.ts";
import {
  decodeAccount,
  decodeChallenge,
  decodeCode,
  DEVICE_CHECKS_OFF,
  deviceChecksEnabled,
} from "./device-checks/ipc.ts";
import { sendCheckIn } from "./device-checks/reporter.ts";
import { realTimers } from "./device-checks/scheduler.ts";
import { toDevicePlatform } from "./device-checks/shared/platform.ts";
import { createDeviceTokenStore } from "./device-checks/store.ts";
import { startNetworkGuard } from "./native-browser/guard.ts";
import { createNativeBrowsers } from "./native-browser/host.ts";
import { createViewHolds, decodeHoldToken } from "./native-browser/hold.ts";
import { connectNativeStream } from "./native-browser/stream.ts";
import { lineTrace, noTrace } from "./native-browser/trace.ts";
import {
  decodeSigninCode,
  decodeSite,
  sendSignin,
  signinCookies,
} from "./native-browser/signin.ts";
import {
  browserSession,
  debuggerDriver,
  decodePng,
  guardBrowserPage,
  isBrowserPartition,
  isBrowserSession,
} from "./native-browser/electron.ts";
import {
  decodeChatKey,
  decodePartition,
  decodeTabId,
  decodeTabUrl,
  decodeWebContentsId,
} from "./native-browser/ipc.ts";

// Node's fetch and WebSocket here trust what the system trusts, as Chromium does: the relay's
// socket needs it, and in dev so does mkcert's local certificate.
setDefaultCACertificates([...getCACertificates("default"), ...getCACertificates("system")]);

// Fixed data folders, so renaming the app keeps sign-ins and settings. Releases use the bundle id;
// dev keeps the package's name, so a dev copy and an installed app run side by side (each holds
// its own single-instance lock) and never share sessions.
app.setPath(
  "userData",
  app.isPackaged
    ? join(app.getPath("appData"), "ai.trycomp.desktop")
    : join(app.getPath("appData"), "@comp", "desktop"),
);

app.setName("Comp AI");

/** Baked in by build.ts for release builds (`bun run package`); null in dev, which reads the env. */
declare const COMP_PACKAGED_WEB_URL: string | null;
declare const COMP_PACKAGED_API_URL: string | null;

const WEB_URL = new URL(
  COMP_PACKAGED_WEB_URL ?? process.env["COMP_WEB_URL"] ?? "https://localhost:3000",
);

const API_URL = new URL(
  COMP_PACKAGED_API_URL ?? process.env["COMP_API_URL"] ?? "http://localhost:3001",
);

const CSP = contentSecurityPolicy(!app.isPackaged);

/** The native browser's diagnostic log: in dev it lands in `.dev/app.log` (ADR 0049). */
const nativeTrace =
  !app.isPackaged || process.env["COMP_NATIVE_BROWSER_TRACE"] === "1"
    ? lineTrace((line) => process.stdout.write(`${line}\n`))
    : noTrace;

// Chromium net errors worth retrying while the dev server starts: refused, reset, not reachable.
const RETRYABLE_LOAD_ERRORS = new Set([-102, -101, -105, -106, -109, -118]);

// macOS may deliver a universal link before Electron is ready to create a window.
let pendingLink: string | undefined;

function openUniversalLink(url: string) {
  if (!isAppUrl(url, WEB_URL.origin)) return;
  const target = new URL(url);

  if (
    target.protocol !== "https:" ||
    !["/companies", "/contacts", "/deals"].includes(target.pathname)
  )
    return;
  pendingLink = target.href;

  if (!window) {
    if (app.isReady()) focusWindow();

    return;
  }

  void window.loadURL(pendingLink);
  pendingLink = undefined;
  focusWindow();
}

app.on("open-url", (event, url) => {
  event.preventDefault();
  openUniversalLink(url);
});

app.on("continue-activity", (event, type, _info, details) => {
  if (type === "NSUserActivityTypeBrowsingWeb" && details.webpageURL) {
    event.preventDefault();
    openUniversalLink(details.webpageURL);
  }
});

let window: BrowserWindow | null = null;
let inFlightSignIn: Promise<DesktopHandoff> | null = null;

// Every renderer is sandboxed, including any created by a dependency.
app.enableSandbox();

/** Chat browser webviews by web contents id: which chat and tab each shows (ADR 0049). */
const browserPages = new Map<number, { chat: string; tab: string }>();

// Guards for every web contents, not only the main window.
app.on("web-contents-created", (_event, contents) => {
  // A scheduled capture's hidden window (ADR 0058) is in a browser partition: it gets a chat
  // browser page's guards, never the app window's.
  if (contents.getType() === "window" && isBrowserSession(contents.session)) {
    guardBrowserPage(contents, () => undefined);

    return;
  }

  // A chat browser's page browses the web (through the network guard), not the app.
  if (contents.getType() === "webview") {
    contents.on("render-process-gone", (_e, details) =>
      nativeTrace("page.crashed", { webContents: contents.id, reason: details.reason }),
    );
    contents.on("did-fail-load", (_e, code, description, url, isMainFrame) => {
      if (isMainFrame && code !== -3)
        nativeTrace("page.failed", { webContents: contents.id, code, description, url });
    });
    guardBrowserPage(contents, (url) => {
      const page = browserPages.get(contents.id);

      if (page) void nativeBrowsers.open(page.chat, url).catch(() => undefined);
    });

    return;
  }

  contents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternal(url)) void shell.openExternal(url);

    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (isAppUrl(url, WEB_URL.origin)) return;

    event.preventDefault();

    if (isAllowedExternal(url)) void shell.openExternal(url);
  });
  contents.on("will-redirect", (event, url) => {
    if (!isAppUrl(url, WEB_URL.origin)) event.preventDefault();
  });
  // Only the app window hosts webviews: chat browser tabs in a partition main set up, hardened
  // whatever the page asked for (ADR 0049).
  contents.on("will-attach-webview", (event, webPreferences, params) => {
    if (
      contents !== window?.webContents ||
      !isAppUrl(contents.getURL(), WEB_URL.origin) ||
      !isBrowserPartition(params["partition"] ?? "") ||
      !hardenWebview({ webPreferences, params })
    )
      event.preventDefault();
  });
});

function hardenSession() {
  const ses = session.defaultSession;
  ses.setSpellCheckerEnabled(false);

  // Deny by default; the app itself may copy and notify (`allowsPermission`).
  ses.setPermissionRequestHandler((contents, permission, callback) =>
    callback(allowsPermission(permission, contents.getURL(), WEB_URL.origin)),
  );
  ses.setPermissionCheckHandler((_contents, permission, origin) =>
    allowsPermission(permission, origin, WEB_URL.origin),
  );

  ses.webRequest.onHeadersReceived({ urls: [`${WEB_URL.origin}/*`] }, (details, callback) => {
    callback({
      responseHeaders: { ...details.responseHeaders, "Content-Security-Policy": [CSP] },
    });
  });
}

let quitting = false;

function savedBounds() {
  try {
    const bounds = JSON.parse(
      readFileSync(join(app.getPath("userData"), "window-bounds.json"), "utf8"),
    );

    const { x, y, width, height } = bounds;

    if (
      [x, y, width, height].every(Number.isSafeInteger) &&
      width >= 900 &&
      height >= 600 &&
      screen
        .getAllDisplays()
        .some(
          ({ workArea: r }) =>
            x + width > r.x + 80 && x < r.x + r.width - 80 && y >= r.y && y < r.y + r.height - 40,
        )
    )
      return { x, y, width, height };
  } catch {
    /* First launch or an unreadable preference. */
  }

  return {};
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    ...savedBounds(),
    minWidth: 900,
    minHeight: 600,
    show: false,
    // Matches the theme `--background` token so the first paint does not flash the wrong mode.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#000000" : "#fcfcfc",
    titleBarStyle: "hiddenInset",
    // Near the corner, as in native macOS apps, and centered (y ≈ 30px) on the web app's title
    // rows: the sidebar's top row and the page header (@comp/ui PageShellHeader). Move them together.
    trafficLightPosition: { x: 16, y: 23 },
    webPreferences: {
      // Not __dirname: Bun inlines it as the source directory at build time.
      preload: join(app.getAppPath(), "dist", "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      // Chat browser tabs (ADR 0049); `will-attach-webview` hardens every one.
      webviewTag: true,
      spellcheck: false,
    },
  });

  win.webContents.on("context-menu", (_event, params) => {
    if (params.isEditable) {
      Menu.buildFromTemplate([
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ]).popup({ window: win });
    } else if (params.selectionText) {
      Menu.buildFromTemplate([{ role: "copy" }]).popup({ window: win });
    }
  });

  win.once("ready-to-show", () => win.showInactive());

  // Dev only: the web server may still be starting. Retry connection errors with backoff, and
  // show the window after a few tries so a dead server is visible, not an app that never opens.
  let attempt = 0;

  win.webContents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
    const retryable =
      !app.isPackaged &&
      isMainFrame &&
      RETRYABLE_LOAD_ERRORS.has(code) &&
      isAppUrl(url, WEB_URL.origin);

    if (!retryable) return;

    attempt += 1;

    if (attempt === 4) win.showInactive();

    setTimeout(
      () => {
        if (!win.isDestroyed()) void win.loadURL(url);
      },
      Math.min(250 * 2 ** attempt, 5000),
    );
  });
  win.webContents.on("did-finish-load", () => {
    attempt = 0;
  });

  void win.loadURL(pendingLink ?? WEB_URL.href);
  pendingLink = undefined;
  win.webContents.on("did-start-navigation", (_event, _url, _inPlace, isMainFrame) => {
    if (isMainFrame && !_inPlace) {
      nativeTrace("window.navigated", { url: _url.slice(0, 120) });
      stopBrowserRelays();
      nativeBrowsers.clear(isAppUrl(_url, WEB_URL.origin) && _url === win.webContents.getURL());
    }
  });
  win.on("close", (event) => {
    try {
      writeFileSync(
        join(app.getPath("userData"), "window-bounds.json"),
        JSON.stringify(win.getNormalBounds()),
      );
    } catch {
      /* Optional preference. */
    }

    if (process.platform === "darwin" && !quitting) {
      event.preventDefault();
      win.hide();
    }
  });
  win.on("closed", () => {
    stopBrowserRelays();
    nativeBrowsers.clear();
    window = null;
  });

  return win;
}

function focusWindow() {
  window ??= createWindow();

  if (window.isMinimized()) window.restore();

  window.show();
  window.focus();
}

/** IPC is accepted only from the app's own top-level frame. */
function assertTrustedSender(event: IpcMainEvent | IpcMainInvokeEvent) {
  if (
    !isTrustedSender(
      { frame: event.senderFrame, mainFrame: event.sender.mainFrame },
      WEB_URL.origin,
    )
  ) {
    throw new Error("IPC from an untrusted frame");
  }
}

/**
 * Google sign-in in the system browser (RFC 8252): loopback listener + state + PKCE. Resolves
 * with a single-use code and the verifier; the renderer redeems both for its own session.
 */
async function signInWithGoogle(): Promise<DesktopHandoff> {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const loop = await startLoopback();

  try {
    const start = new URL("/api/desktop/google", API_URL);

    start.searchParams.set("port", String(loop.port));
    start.searchParams.set("state", loop.state);
    start.searchParams.set("challenge", challenge);
    await shell.openExternal(start.href);

    return { code: await loop.code, verifier };
  } finally {
    loop.close();
    focusWindow();
  }
}

ipcMain.handle(DESKTOP_IPC.signInWithGoogle, (event) => {
  assertTrustedSender(event);
  // One attempt at a time: a second click joins the attempt already open in the browser.
  inFlightSignIn ??= signInWithGoogle().finally(() => {
    inFlightSignIn = null;
  });

  return inFlightSignIn;
});

let slackLoop: Awaited<ReturnType<typeof startLoopback>> | undefined;

ipcMain.handle(DESKTOP_IPC.prepareSlack, async (event) => {
  assertTrustedSender(event);
  const loop = await startLoopback(undefined, "Slack authorization");
  slackLoop?.close();
  slackLoop = loop;

  return { port: loop.port, state: loop.state };
});

ipcMain.handle(DESKTOP_IPC.authorizeSlack, async (event, state: string, href: string) => {
  assertTrustedSender(event);
  const loop = slackLoop;
  const url = URL.parse(href);

  if (
    !loop ||
    loop.state !== state ||
    url?.origin !== "https://slack.com" ||
    url.pathname !== "/oauth/v2/authorize"
  )
    throw new Error("Invalid Slack authorization request.");

  try {
    await shell.openExternal(url.href);

    return await loop.code;
  } finally {
    loop.close();

    if (slackLoop === loop) slackLoop = undefined;
    focusWindow();
  }
});

const browserRelays = new Map<
  string,
  {
    abort: AbortController;
    ready: Promise<void>;
    idle: () => boolean;
    browserSeenAt: () => number | undefined;
    /** The last time an open chat view asked for this relay (every 5 s while it's open). */
    wantedAt: number;
  }
>();

let relaySweep: ReturnType<typeof setInterval> | undefined;

function stopBrowserRelays() {
  if (browserRelays.size) nativeTrace("relay.stop-all", { relays: browserRelays.size });

  for (const relay of browserRelays.values()) relay.abort.abort();
  browserRelays.clear();
  clearInterval(relaySweep);
  relaySweep = undefined;
}

/** Ends relays that nothing uses any more (see relayUnused). */
function sweepBrowserRelays() {
  const now = Date.now();

  for (const [key, relay] of browserRelays)
    if (
      relayUnused({
        now,
        wantedAt: relay.wantedAt,
        idle: relay.idle(),
        browserSeenAt: relay.browserSeenAt(),
      })
    ) {
      nativeTrace("relay.swept", { relay: key });
      relay.abort.abort();
      browserRelays.delete(key);
    }

  if (!browserRelays.size) {
    clearInterval(relaySweep);
    relaySweep = undefined;
  }
}

let networkGuard: ReturnType<typeof startNetworkGuard> | undefined;

/** A chat's native browser (ADR 0049): its partition behind the network guard, and its tabs. */
async function startNativeBrowser(chat: string, partition: string) {
  networkGuard ??= startNetworkGuard();
  await browserSession(partition, (await networkGuard).port);
  nativeBrowsers.ensure(chat, partition);
}

const cdpVersion = () => ({
  product: `Chrome/${process.versions.chrome}`,
  userAgent: browserUserAgent(session.defaultSession.getUserAgent()),
});

ipcMain.handle(
  DESKTOP_IPC.startBrowserRelay,
  async (event, chatId: string, sessionId: string, partition?: string) => {
    assertTrustedSender(event);

    chatBrowserIds(chatId, sessionId);
    const key = `${chatId}/${sessionId}`;
    const chat = `${chatId}:${sessionId}`;
    // With the member's partition, this chat's browser shows here natively (ADR 0049).
    const nativePartition = decodePartition(partition);
    const native = nativePartition !== null;

    if (nativePartition) await startNativeBrowser(chat, nativePartition);

    const existing = browserRelays.get(key);

    // Relay failures retry on the renderer's next call; rejecting would only log each attempt.
    if (existing) {
      existing.wantedAt = Date.now();

      return existing.ready.catch(() => undefined);
    }

    if (browserRelays.size >= 8) {
      // As T3 Code reclaims tab slots: the idle relay a chat view wanted longest ago gives way.
      const unused = [...browserRelays]
        .filter(([, relay]) => relay.idle())
        .toSorted(([, a], [, b]) => a.wantedAt - b.wantedAt)[0];

      if (!unused)
        throw new Error(
          "Eight browsers are using your network. Wait for one to finish before opening another.",
        );
      nativeTrace("relay.evicted", { relay: unused[0], for: key });
      unused[1].abort.abort();
      browserRelays.delete(unused[0]);
    }

    const abort = new AbortController();

    const endpoint = new URL(
      `/api/chats/${chatId}/agent/eve/v1/browser/${sessionId}/relay`,
      WEB_URL,
    );

    const relay = startBrowserRelay(
      endpoint.href,
      (input, init) => session.defaultSession.fetch(input, init),
      abort.signal,
      undefined,
      undefined,
      undefined,
      undefined,
      native
        ? (stream, port) =>
            connectNativeStream({
              browsers: nativeBrowsers,
              chat,
              stream,
              port,
              version: cdpVersion(),
              decodePng,
              hold: (tab) => viewHolds.hold(chat, tab),
              trace: nativeTrace,
            })
        : null,
    );

    nativeTrace("relay.start", { relay: key, native });

    browserRelays.set(key, {
      abort,
      ready: relay.ready,
      idle: relay.idle,
      browserSeenAt: relay.browserSeenAt,
      wantedAt: Date.now(),
    });
    relaySweep ??= setInterval(sweepBrowserRelays, 60_000);
    void relay.done
      .then(
        () => nativeTrace("relay.end", { relay: key, aborted: abort.signal.aborted }),
        (error: Error) =>
          nativeTrace("relay.end", {
            relay: key,
            aborted: abort.signal.aborted,
            error: String(error?.message ?? error),
          }),
      )
      .finally(() => {
        if (browserRelays.get(key)?.abort === abort) browserRelays.delete(key);
      });

    return relay.ready.catch(() => undefined);
  },
);

app.on("before-quit", stopBrowserRelays);

const nativeBrowsers = createNativeBrowsers({
  publish: (chat, state) => window?.webContents.send(DESKTOP_IPC.nativeChat, chat, state),
  newId: () => randomBytes(16).toString("hex").toUpperCase(),
  cookiesImported: (partition) => importedPartitions.has(partition),
  trace: nativeTrace,
});

/** Partitions the person's browser cookies were imported into since the app started. */
const importedPartitions = new Set<string>();

function nativeChat(chat: string) {
  const key = decodeChatKey(chat);

  if (!nativeBrowsers.has(key)) throw new Error("This chat has no browser here");

  return key;
}

ipcMain.handle(DESKTOP_IPC.nativeChats, (event) => {
  assertTrustedSender(event);

  return nativeBrowsers.all();
});

ipcMain.handle(DESKTOP_IPC.nativeOpenTab, (event, chat: string, url?: string) => {
  assertTrustedSender(event);

  return nativeBrowsers.open(nativeChat(chat), decodeTabUrl(url));
});

ipcMain.handle(DESKTOP_IPC.nativeCloseTab, (event, chat: string, tab: string) => {
  assertTrustedSender(event);
  nativeBrowsers.close(nativeChat(chat), decodeTabId(tab));
});

/**
 * A still of a chat tab's page as it shows now, as a JPEG data URL (ADR 0065). Null when nobody
 * would see it (the window is hidden or minimised), or the tab has no webview here.
 */
async function tabStill(chat: string, tab: string) {
  if (!window || !window.isVisible() || window.isMinimized()) return null;

  const id = [...browserPages].find(([, page]) => page.chat === chat && page.tab === tab)?.[0];
  const contents = id === undefined ? undefined : webContents.fromId(id);

  if (!contents || contents.isDestroyed()) return null;

  const image = await contents.capturePage();

  return image.isEmpty() ? null : `data:image/jpeg;base64,${image.toJPEG(70).toString("base64")}`;
}

/** Holds the person's view of a tab still while a screenshot widens its page (ADR 0065). */
const viewHolds = createViewHolds({
  capture: tabStill,
  send: (hold) => window?.webContents.send(DESKTOP_IPC.nativeHold, hold),
  newToken: () => randomBytes(8).toString("hex"),
});

ipcMain.handle(DESKTOP_IPC.nativeHeld, (event, token: string) => {
  assertTrustedSender(event);
  viewHolds.held(decodeHoldToken(token));
});

/** A still the web app shows over a tab before an evidence capture expands its page. */
ipcMain.handle(DESKTOP_IPC.nativeFreeze, (event, chat: string, tab: string) => {
  assertTrustedSender(event);

  return tabStill(nativeChat(chat), decodeTabId(tab)).catch(() => null);
});

/**
 * The web app mounted a tab's webview. Main checks it's a webview this window hosts, in the
 * chat's partition, then attaches its debugger for the agent.
 */
ipcMain.handle(
  DESKTOP_IPC.nativeRegisterTab,
  (event, chat: string, tab: string, webContentsId: number) => {
    assertTrustedSender(event);

    const key = nativeChat(chat);
    const id = decodeTabId(tab);
    const contents = webContents.fromId(decodeWebContentsId(webContentsId));
    const state = nativeBrowsers.snapshot(key);

    if (
      !contents ||
      !state ||
      contents.getType() !== "webview" ||
      contents.hostWebContents !== event.sender ||
      contents.session !== session.fromPartition(state.partition) ||
      !state.tabs.some((each) => each.id === id)
    )
      throw new Error("Not a browser tab of this chat");

    const known = browserPages.get(contents.id);

    if (known?.chat === key && known.tab === id) {
      nativeBrowsers.changed(key, id);

      return;
    }

    browserPages.set(contents.id, { chat: key, tab: id });
    const changed = () => nativeBrowsers.changed(key, id);

    contents.on("did-start-navigation", (_event, url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) nativeBrowsers.opening(key, id, url);
    });
    contents.on("did-navigate", changed);
    contents.on("did-navigate-in-page", changed);
    contents.on("page-title-updated", changed);
    // A load that fails or is refused leaves the address the tab really has.
    contents.on("did-stop-loading", changed);
    contents.once("destroyed", () => {
      browserPages.delete(contents.id);
      nativeBrowsers.unregister(key, id);
    });
    nativeTrace("tab.registered", { chat: key, tab: id, webContents: contents.id });
    nativeBrowsers.register(key, id, debuggerDriver(contents, nativeTrace));
  },
);

ipcMain.handle(DESKTOP_IPC.nativeClearCookies, async (event, partition: string) => {
  assertTrustedSender(event);

  const chosen = decodePartition(partition);

  if (!chosen || !isBrowserPartition(chosen)) throw new Error("Not a chat browser");

  await session.fromPartition(chosen).clearStorageData({ storages: ["cookies"] });
  importedPartitions.delete(chosen);
  nativeBrowsers.republish(chosen);
});

/** The sign-in save goes out without any session's cookies: its code is its only credential. */
const signinFetch = (url: string, init: RequestInit) =>
  session.fromPartition("browser-signins").fetch(url, { ...init, credentials: "omit" });

/**
 * Saves a chat browser's sign-in for scheduled captures (ADR 0058). Main reads the partition's
 * cookies for the code's site and sends them to the API with the code alone: the window never
 * sees a cookie, and this request carries no session.
 */
ipcMain.handle(
  DESKTOP_IPC.nativeSaveSignin,
  async (event, chat: string, tab: string, code: string, site: string) => {
    assertTrustedSender(event);

    const key = nativeChat(chat);
    const id = decodeTabId(tab);
    const state = nativeBrowsers.snapshot(key);
    const page = state?.tabs.find((each) => each.id === id);

    if (!state || !page) throw new Error("Not a browser tab of this chat");

    const chosenSite = decodeSite(site);
    const cookies = await session.fromPartition(state.partition).cookies.get({});

    return sendSignin(
      { fetch: signinFetch, apiUrl: API_URL.origin },
      { code: decodeSigninCode(code), url: page.url, cookies: signinCookies(cookies, chosenSite) },
    );
  },
);

const run = promisify(execFile);

function chatBrowserIds(chatId: string, sessionId: string) {
  if (
    String(chatId) !== chatId ||
    String(sessionId) !== sessionId ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(chatId) ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)
  )
    throw new Error("Invalid browser session");
}

/** The person's main browser, read from disk; only macOS Chromium browsers are supported. */
/** What the desktop can read: a browser's cookies, or a browser macOS keeps private. */
interface CookieAccess {
  readonly source?: CookieSource;
  readonly blocked?: CookieBrowser;
}

/**
 * The person's main browser, read from disk; only macOS Chromium browsers are supported. macOS
 * keeps other apps' data private until the person allows it (Full Disk Access), so a browser
 * that is installed but unreadable comes back as `blocked`.
 */
function cookieSource(): CookieAccess {
  if (process.platform !== "darwin") return {};

  let denied = false;

  function guard<T>(read: () => T) {
    try {
      return read();
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        (error.code === "EPERM" || error.code === "EACCES")
      )
        denied = true;

      return undefined;
    }
  }

  const source = findCookieSource(join(app.getPath("appData")), {
    readText: (path) => guard(() => readFileSync(path, "utf8")),
    modifiedAt: (path) => guard(() => statSync(path).mtimeMs),
  });

  // Reading the file is what macOS guards; finding it is not enough.
  if (source) guard(() => closeSync(openSync(source.path, "r")));

  if (!denied) return source ? { source } : {};

  return {
    blocked:
      source?.browser ??
      COOKIE_BROWSERS.find((browser) => existsSync(browser.app)) ??
      COOKIE_BROWSERS[0],
  };
}

/** The browser's cookie database, read from a copy: the browser keeps the file open. */
async function readCookieDatabase(path: string) {
  const folder = mkdtempSync(join(tmpdir(), "comp-cookies-"));

  try {
    for (const suffix of ["", "-journal", "-wal"])
      if (existsSync(path + suffix)) copyFileSync(path + suffix, join(folder, `Cookies${suffix}`));

    const { DatabaseSync } = await import("node:sqlite");
    const database = new DatabaseSync(join(folder, "Cookies"), { readOnly: true });

    try {
      const meta = database.prepare("select value from meta where key = 'version'").get();

      const statement = database.prepare(
        "select host_key, name, value, encrypted_value, path, expires_utc, is_secure, is_httponly, samesite, has_expires from cookies",
      );

      // Expiry times count microseconds since 1601, past the safe integer range.
      statement.setReadBigInts(true);

      return {
        version: Number(meta?.["value"] ?? 0),
        rows: statement.all().flatMap((row) => Option.toArray(decodeCookieRow(row))),
      };
    } finally {
      database.close();
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The installed supported browsers' own app icons, the cookie source's first. */
async function browserIcons(first: string) {
  const installed = COOKIE_BROWSERS.filter((browser) => existsSync(browser.app)).toSorted(
    (a, b) => Number(b.name === first) - Number(a.name === first),
  );

  const icons = await Promise.all(
    installed.slice(0, 3).map((browser) =>
      // The app's own icon, through Quick Look. `app.getFileIcon` returns the generic app icon for
      // a bundle, and its `large` size aborts the whole process on macOS.
      nativeImage.createThumbnailFromPath(browser.app, { width: 128, height: 128 }).then(
        (icon) => icon.toDataURL(),
        () => undefined,
      ),
    ),
  );

  return icons.filter((icon) => icon !== undefined);
}

ipcMain.handle(DESKTOP_IPC.browserCookieSource, async (event) => {
  assertTrustedSender(event);
  const { source, blocked } = cookieSource();
  const browser = source?.browser ?? blocked;

  return browser
    ? { name: browser.name, icons: await browserIcons(browser.name), blocked: Boolean(blocked) }
    : null;
});

ipcMain.on(DESKTOP_IPC.openPrivacySettings, (event) => {
  assertTrustedSender(event);
  void shell.openExternal(
    "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
  );
});

/** The sites the browser has cookies for. Host names only: nothing is decrypted. */
ipcMain.handle(DESKTOP_IPC.browserCookieSites, async (event) => {
  assertTrustedSender(event);
  const { source } = cookieSource();

  return source ? cookieSites((await readCookieDatabase(source.path)).rows) : [];
});

/**
 * Copies the person's browser cookies for the chosen sites (all when null) into a chat's shared
 * browser. The values stay in this process: it reads them, decrypts them with the browser's
 * Keychain key (macOS asks first) and posts them to the chat's browser itself. The renderer only
 * learns how many were imported.
 */
ipcMain.handle(
  DESKTOP_IPC.importBrowserCookies,
  async (
    event,
    chatId: string,
    sessionId: string,
    sites: readonly string[] | null,
    partition?: string,
  ) => {
    assertTrustedSender(event);
    chatBrowserIds(chatId, sessionId);

    // A native browser's cookies go into its partition, never through the network.
    const decoded = decodePartition(partition);
    const native = decoded && isBrowserPartition(decoded) ? decoded : null;

    const chosen = decodeChosenSites(sites);
    const only = chosen ? new Set(chosen) : undefined;
    const { source, blocked } = cookieSource();

    if (blocked)
      throw new Error(
        `macOS is blocking access to ${blocked.name}. Allow Full Disk Access for this app in System Settings.`,
      );

    if (!source) throw new Error("No supported browser with cookies was found.");

    const password = await run("security", [
      "find-generic-password",
      "-w",
      "-s",
      source.browser.keychain,
    ]).then(
      (result) => result.stdout.trim(),
      () => {
        throw new Error(`Allow access to ${source.browser.name}'s cookies in the Keychain prompt.`);
      },
    );

    const { rows, version } = await readCookieDatabase(source.path);
    const cookies = cookiesFromRows(rows, cookieKey(password), version, Date.now(), only);

    if (!cookies.length) throw new Error(`${source.browser.name} has no cookies for those sites.`);

    if (native) {
      const jar = session.fromPartition(native).cookies;

      const results = await Promise.allSettled(
        parseBrowserCookies(cookies).map((cookie) => {
          const details: Electron.CookiesSetDetails = {
            url: `http${cookie.secure ? "s" : ""}://${cookie.domain.replace(/^\./, "")}${cookie.path}`,
            name: cookie.name,
            value: cookie.value,
            path: cookie.path,
            secure: cookie.secure,
            httpOnly: cookie.httpOnly,
            sameSite:
              cookie.sameSite === "Strict"
                ? "strict"
                : cookie.sameSite === "None"
                  ? "no_restriction"
                  : "lax",
          };

          // Host-only cookies (no leading dot) stay host-only.
          if (cookie.domain.startsWith(".")) details.domain = cookie.domain;

          if (cookie.expires > 0) details.expirationDate = cookie.expires;

          return jar.set(details);
        }),
      );

      const count = results.filter((result) => result.status === "fulfilled").length;

      if (!count) throw new Error("The browser could not import the cookies. Try again.");

      importedPartitions.add(native);
      nativeBrowsers.republish(native);

      return { browser: source.browser.name, count };
    }

    const response = await session.defaultSession.fetch(
      new URL(`/api/chats/${chatId}/agent/eve/v1/browser/${sessionId}/action`, WEB_URL).href,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "cookies", cookies }),
      },
    );

    if (!response.ok) throw new Error("The browser could not import the cookies. Try again.");

    return { browser: source.browser.name, count: cookies.length };
  },
);

const haptics = createHaptics({
  platform: process.platform,
  now: () => performance.now(),
  load: () => nativeHaptics(createRequire(join(app.getAppPath(), "package.json"))),
});

ipcMain.on(DESKTOP_IPC.haptic, (event) => {
  assertTrustedSender(event);
  haptics.perform();
});

const TRACK_FILE = join(app.getPath("userData"), "update-track.json");

function readTrackFile() {
  try {
    return readFileSync(TRACK_FILE, "utf8");
  } catch {
    return undefined;
  }
}

// Releases come from GitHub Releases through electron-updater (ADR 0046), Stable or Nightly
// (ADR 0051).
const updates = createUpdates({
  load: () => import("electron-updater").then((module) => module.autoUpdater),
  currentVersion: app.getVersion(),
  disabled: updatesDisabledReason({
    packaged: app.isPackaged,
    platform: process.platform,
    inApplicationsFolder: process.platform !== "darwin" || app.isInApplicationsFolder(),
    version: app.getVersion(),
  }),
  track: parseSavedTrack(readTrackFile()),
  saveTrack: (track) => writeFileSync(TRACK_FILE, serializeTrack(track)),
  now: Date.now,
  setTimeout,
  setInterval,
  publish: (state) => window?.webContents.send(DESKTOP_IPC.updateChanged, state),
});

ipcMain.handle(DESKTOP_IPC.updateState, (event) => {
  assertTrustedSender(event);

  return updates.state();
});

ipcMain.handle(DESKTOP_IPC.checkForUpdates, (event) => {
  assertTrustedSender(event);

  return updates.check();
});

ipcMain.on(DESKTOP_IPC.installUpdate, (event) => {
  assertTrustedSender(event);
  updates.install();
});

ipcMain.handle(DESKTOP_IPC.setUpdateTrack, (event, track: string) => {
  assertTrustedSender(event);
  const chosen = DESKTOP_UPDATE_TRACKS.find((known) => known === track);

  if (!chosen) throw new Error("Unknown update track");

  return updates.setTrack(chosen);
});

// Device checks (ADR 0056): this computer's security settings, reported to the signed-in member's
// workspace with the device's own token. Every packaged build, and dev unless COMP_DEVICE_CHECKS=0.
const devicePlatform = toDevicePlatform(process.platform);

/**
 * Enrolment and check-ins go through Chromium's network stack, so a managed laptop's system proxy
 * and PAC apply as they do in the window. They use their own in-memory session (no `persist:`), so
 * the window's cookies are never sent: the code and the device token are the only credentials.
 */
const deviceChecksFetch = (url: string, init: RequestInit) =>
  session.fromPartition("device-checks").fetch(url, { ...init, credentials: "omit" });

/** Native notices shown until they are clicked or closed, so they are not collected first. */
const shownNotices = new Set<Notification>();

/** Sign-ins a scheduled capture waits for: a native notice, and the page's chat on a click. */
const signinNotices = createSigninNotices({
  show: ({ title, body, onClick }) => {
    if (!Notification.isSupported()) return;

    const notice = new Notification({ title, body });

    shownNotices.add(notice);
    notice.on("click", () => {
      shownNotices.delete(notice);
      onClick();
    });
    notice.on("close", () => shownNotices.delete(notice));
    notice.show();
  },
  windowFocused: () => Boolean(window?.isFocused()),
  request: () => {
    focusWindow();

    const contents = window?.webContents;

    // A page that is still loading takes the request itself when it starts.
    if (contents && !contents.isLoading() && isAppUrl(contents.getURL(), WEB_URL.origin))
      contents.send(DESKTOP_IPC.signinRequested);
  },
  now: Date.now,
});

ipcMain.handle(DESKTOP_IPC.takeSigninRequest, (event) => {
  assertTrustedSender(event);

  return signinNotices.take();
});

/** Scheduled captures for sign-ins that only work on this computer (ADR 0058). */
const captureJobs = createCaptureJobRunner({
  capture: windowCapture(async () => {
    networkGuard ??= startNetworkGuard();

    return (await networkGuard).port;
  }),
  post: postCaptureResult({
    fetch: deviceChecksFetch,
    apiUrl: API_URL.origin,
    path: API_ROUTES.CAPTURE_JOBS,
  }),
  log: (message) => console.log(`[capture-jobs] ${message}`),
  onSigninNeeded: signinNotices.needed,
  // A sign-in in the member's browser runs the jobs that wait for its site at once (ADR 0061).
  watchCookies: (partition, listener) => {
    const cookies = session.fromPartition(partition).cookies;

    const changed = (
      _event: Electron.Event,
      cookie: Electron.Cookie,
      _cause: string,
      removed: boolean,
    ) => {
      if (!removed && cookie.domain) listener(cookie.domain);
    };

    cookies.on("changed", changed);

    return () => {
      cookies.off("changed", changed);
    };
  },
});

const deviceChecks = deviceChecksEnabled({
  packaged: app.isPackaged,
  flag: process.env["COMP_DEVICE_CHECKS"],
})
  ? createDeviceChecks({
      store: createDeviceTokenStore(join(app.getPath("userData"), "device-checks"), safeStorage, {
        platform: process.platform,
      }),
      appVersion: app.getVersion(),
      deviceFacts: async () => {
        const info = await getDeviceInfo();

        return info.hardwareUuid === null ? null : { ...info, hardwareUuid: info.hardwareUuid };
      },
      // Only the challenge goes to the window; the verifier stays in this process.
      requestCode: (challenge) => {
        const contents = window?.webContents;

        if (!contents || contents.isDestroyed() || !isAppUrl(contents.getURL(), WEB_URL.origin))
          return false;

        contents.send(DESKTOP_IPC.deviceChecksCodeRequest, challenge);

        return true;
      },
      redeem: (body) => redeemEnrolment({ fetch: deviceChecksFetch, apiUrl: API_URL.origin }, body),
      runChecks: (expected) => runAllChecks({ platform: devicePlatform, expected }),
      osVersion: () => getCurrentOSVersion(),
      send: (token, body, signal) =>
        sendCheckIn({ fetch: deviceChecksFetch, apiUrl: API_URL.origin }, token, body, signal),
      newRunId: () => crypto.randomUUID(),
      timers: realTimers,
      now: Date.now,
      log: (message) => console.log(`[device-checks] ${message}`),
      // The Devices tab shows where this computer stands; only the app's own page hears it.
      report: (state) => {
        const contents = window?.webContents;

        if (contents && !contents.isDestroyed() && isAppUrl(contents.getURL(), WEB_URL.origin))
          contents.send(DESKTOP_IPC.deviceChecksStateChanged, state);
      },
      onCaptureJobs: (input) => void captureJobs(input),
    })
  : null;

ipcMain.handle(DESKTOP_IPC.deviceChecksState, (event) => {
  assertTrustedSender(event);

  return deviceChecks?.state() ?? DEVICE_CHECKS_OFF;
});

ipcMain.on(DESKTOP_IPC.deviceChecksAccount, (event, account: DeviceChecksAccount | null) => {
  assertTrustedSender(event);

  const decoded = decodeAccount(account);

  void deviceChecks?.setAccount(decoded).catch((error: Error) => {
    console.log(`[device-checks] ${error.message}`);
  });
});

ipcMain.handle(DESKTOP_IPC.deviceChecksEnrol, async (event, challenge: string, code: string) => {
  assertTrustedSender(event);
  await deviceChecks?.enrol(decodeChallenge(challenge), decodeCode(code));
});

app.on("before-quit", () => {
  quitting = true;
  deviceChecks?.stop();
});

async function launch() {
  await app.whenReady();
  hardenSession();
  // Open the connection to the app origin (it also serves /api) before the window exists, so
  // the first document request skips DNS, TCP and TLS setup.
  session.defaultSession.preconnect({ url: WEB_URL.origin, numSockets: 2 });
  window ??= createWindow();
  updates.start();

  app.on("activate", () => {
    focusWindow();
  });
}

// One app instance: a second launch focuses the existing window and exits immediately.
if (app.requestSingleInstanceLock()) {
  app.on("second-instance", focusWindow);
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });
  void launch();
} else {
  app.exit(0);
}
