import { DESKTOP_IPC, DESKTOP_UPDATE_TRACKS, type DesktopHandoff } from "@crm/core/desktop";
import {
  app,
  BrowserWindow,
  ipcMain,
  nativeImage,
  nativeTheme,
  session,
  shell,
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
  contentSecurityPolicy,
  isAllowedExternal,
  isAppUrl,
} from "./security.ts";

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
    : join(app.getPath("appData"), "@crm", "desktop"),
);

app.setName("Comp AI");

/** Baked in by build.ts for release builds (`bun run package`); null in dev, which reads the env. */
declare const CRM_PACKAGED_WEB_URL: string | null;
declare const CRM_PACKAGED_API_URL: string | null;

const WEB_URL = new URL(
  CRM_PACKAGED_WEB_URL ?? process.env["CRM_WEB_URL"] ?? "https://localhost:3000",
);

const API_URL = new URL(
  CRM_PACKAGED_API_URL ?? process.env["CRM_API_URL"] ?? "http://localhost:3001",
);

const CSP = contentSecurityPolicy(!app.isPackaged);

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

// Guards for every web contents, not only the main window.
app.on("web-contents-created", (_event, contents) => {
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
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

function hardenSession() {
  const ses = session.defaultSession;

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

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    // Matches the theme `--background` token so the first paint does not flash the wrong mode.
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#000000" : "#fcfcfc",
    titleBarStyle: "hiddenInset",
    // Near the corner, as in native macOS apps, and centered (y ≈ 30px) on the web app's title
    // rows: the sidebar's top row and the page header (@crm/ui PageShellHeader). Move them together.
    trafficLightPosition: { x: 16, y: 23 },
    webPreferences: {
      // Not __dirname: Bun inlines it as the source directory at build time.
      preload: join(app.getAppPath(), "dist", "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: true,
    },
  });

  win.once("ready-to-show", () => win.show());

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

    if (attempt === 4) win.show();

    setTimeout(
      () => {
        if (!win.isDestroyed()) void win.loadURL(WEB_URL.href);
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
    if (isMainFrame && !_inPlace) stopBrowserRelays();
  });
  win.on("closed", () => {
    stopBrowserRelays();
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
  const frame = event.senderFrame;

  if (!frame || frame !== event.sender.mainFrame || !isAppUrl(frame.url, WEB_URL.origin)) {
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
      relay.abort.abort();
      browserRelays.delete(key);
    }

  if (!browserRelays.size) {
    clearInterval(relaySweep);
    relaySweep = undefined;
  }
}

ipcMain.handle(DESKTOP_IPC.startBrowserRelay, async (event, chatId: string, sessionId: string) => {
  assertTrustedSender(event);

  chatBrowserIds(chatId, sessionId);
  const key = `${chatId}/${sessionId}`;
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
    unused[1].abort.abort();
    browserRelays.delete(unused[0]);
  }

  const abort = new AbortController();
  const endpoint = new URL(`/api/chats/${chatId}/agent/eve/v1/browser/${sessionId}/relay`, WEB_URL);

  const relay = startBrowserRelay(
    endpoint.href,
    (input, init) => session.defaultSession.fetch(input, init),
    abort.signal,
  );

  browserRelays.set(key, {
    abort,
    ready: relay.ready,
    idle: relay.idle,
    browserSeenAt: relay.browserSeenAt,
    wantedAt: Date.now(),
  });
  relaySweep ??= setInterval(sweepBrowserRelays, 60_000);
  void relay.done
    .catch(() => undefined)
    .finally(() => {
      if (browserRelays.get(key)?.abort === abort) browserRelays.delete(key);
    });

  return relay.ready.catch(() => undefined);
});

app.on("before-quit", stopBrowserRelays);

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
  const folder = mkdtempSync(join(tmpdir(), "crm-cookies-"));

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
  async (event, chatId: string, sessionId: string, sites: readonly string[] | null) => {
    assertTrustedSender(event);
    chatBrowserIds(chatId, sessionId);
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

async function launch() {
  await app.whenReady();
  hardenSession();
  // Open the connection to the app origin (it also serves /api) before the window exists, so
  // the first document request skips DNS, TCP and TLS setup.
  session.defaultSession.preconnect({ url: WEB_URL.origin, numSockets: 2 });
  window ??= createWindow();
  updates.start();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) window = createWindow();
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
