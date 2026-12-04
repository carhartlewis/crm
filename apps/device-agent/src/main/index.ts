import { execFile } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  app,
  BrowserWindow,
  type IpcMainInvokeEvent,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  safeStorage,
  session,
  shell,
  Tray,
} from "electron";
import { autoUpdater } from "electron-updater";
import { runAllChecks } from "../checks/index.ts";
import { definitionFor } from "../checks/index.ts";
import { GNOME_SCREEN_LOCK_HINT } from "../shared/constants.ts";
import { PLATFORM_LABELS, toDevicePlatform } from "../shared/platform.ts";
import { DeviceCheckKind } from "@comp/core/compliance";
import { Option, Schema } from "effect";
import { type AgentSnapshot, IPC_CHANNELS } from "../shared/types.ts";
import { createAgent } from "./agent.ts";
import { getCurrentOSVersion, getDeviceInfo } from "./device-info.ts";
import { enrolDevice } from "./enrol.ts";
import { sendCheckIn } from "./reporter.ts";
import { createScheduler } from "./scheduler.ts";
import {
  allowsPermission,
  isAllowedExternal,
  isRendererUrl,
  isSettingsUrl,
  RENDERER_CSP,
  RENDERER_SCHEME,
  RENDERER_URL,
  rendererFile,
  windowPreferences,
} from "./security.ts";
import { createStore } from "./store.ts";
import { startUpdater } from "./updater.ts";

/**
 * The device agent's main process: a menu bar (tray) app with one small window. It checks the
 * device every hour and reports to its workspace's API with its own token. The window shows only
 * the bundled renderer, every permission is denied, and the renderer reaches main only through
 * the preload's typed bridge, from its own top-level frame.
 */

declare const COMP_PACKAGED_WEB_URL: string | null;
declare const COMP_PACKAGED_API_URL: string | null;

const WEB_URL = new URL(
  COMP_PACKAGED_WEB_URL ?? process.env["COMP_WEB_URL"] ?? "https://localhost:3000",
).origin;

const API_URL = new URL(
  COMP_PACKAGED_API_URL ?? process.env["COMP_API_URL"] ?? "http://localhost:3001",
).origin;

const platform = toDevicePlatform(process.platform);

// The bundle's own directory from the app path: Bun bakes `__dirname` in as a source path.
const here = join(app.getAppPath(), "dist");
const rendererRoot = join(here, "renderer");

const assets = app.isPackaged
  ? join(process.resourcesPath, "assets")
  : join(app.getAppPath(), "assets");

const log = (message: string) => console.log(`[device-agent] ${message}`);

app.enableSandbox();

protocol.registerSchemesAsPrivileged([
  { scheme: RENDERER_SCHEME, privileges: { standard: true, secure: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();

let window: BrowserWindow | null = null;
let tray: Tray | null = null;
let latest: AgentSnapshot | null = null;

function trayIcon(snapshot: AgentSnapshot | null) {
  const failing = snapshot?.status === "fail";
  const theme = nativeTheme.shouldUseDarkColors ? "dark" : "light";

  if (platform === "macos") {
    const image = nativeImage.createFromPath(
      join(assets, failing ? `tray-fix-${theme}.png` : "trayTemplate.png"),
    );

    image.setTemplateImage(!failing);

    return image;
  }

  const file =
    platform === "windows"
      ? `tray-win-${failing ? "fix-" : ""}${theme}.ico`
      : `tray-linux-${failing ? "fix-" : ""}${theme}.png`;

  return nativeImage.createFromPath(join(assets, file));
}

const STATUS_LINES: Readonly<Record<AgentSnapshot["status"], string>> = {
  pass: "This device passes its checks",
  fail: "This device needs a fix",
  unknown: "Some checks could not be read",
  signed_out: "Not connected to a workspace",
};

function updateTray(snapshot: AgentSnapshot) {
  if (!tray) return;

  tray.setImage(trayIcon(snapshot));
  tray.setToolTip(`Comp AI: ${STATUS_LINES[snapshot.status]}`);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: STATUS_LINES[snapshot.status], enabled: false },
      { type: "separator" },
      { label: "Open Comp AI Device Agent", click: () => showWindow() },
      snapshot.signedIn
        ? {
            label: "Check now",
            enabled: !snapshot.isChecking,
            click: () => void schedule.checkNow(),
          }
        : { label: "Sign in…", click: () => void signIn() },
      { type: "separator" },
      { label: "Quit", click: () => app.quit() },
    ]),
  );
}

const store = createStore(app.getPath("userData"), safeStorage);

const agent = createAgent({
  store,
  platform,
  agentVersion: app.getVersion(),
  deviceName: PLATFORM_LABELS[platform],
  runChecks: (expected) => runAllChecks({ platform, expected }),
  osVersion: () => getCurrentOSVersion(),
  send: (token, body) =>
    sendCheckIn({ fetch: (url, init) => net.fetch(url, init), apiUrl: API_URL }, token, body),
  enrol: async (signal) =>
    enrolDevice({
      webUrl: WEB_URL,
      apiUrl: API_URL,
      agentVersion: app.getVersion(),
      deviceInfo: await getDeviceInfo(),
      openExternal: async (url) => {
        if (!isAllowedExternal(url, app.isPackaged)) throw new Error("Refusing to open that page.");

        await shell.openExternal(url);
      },
      fetch: (url, init) => net.fetch(url, init),
      signal,
    }),
  now: () => new Date(),
  onChange: (snapshot) => {
    latest = snapshot;
    updateTray(snapshot);
    window?.webContents.send(IPC_CHANNELS.SNAPSHOT_CHANGED, snapshot);
  },
});

const schedule = createScheduler({
  runCycle: agent.cycle,
  newRunId: () => crypto.randomUUID(),
});

async function signIn() {
  if (await agent.signIn()) await schedule.checkNow();
}

function createWindow() {
  const created = new BrowserWindow({
    width: 420,
    height: 560,
    show: false,
    resizable: false,
    fullscreenable: false,
    title: "Comp AI Device Agent",
    webPreferences: windowPreferences(join(here, "preload.cjs")),
  });

  created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  created.webContents.on("will-navigate", (event, url) => {
    if (!isRendererUrl(url)) event.preventDefault();
  });
  created.webContents.on("will-attach-webview", (event) => event.preventDefault());
  created.on("closed", () => {
    window = null;
  });

  void created.loadURL(RENDERER_URL);
  created.once("ready-to-show", () => created.show());

  return created;
}

function showWindow() {
  window ??= createWindow();

  if (window.isMinimized()) window.restore();

  window.show();
  window.focus();
}

/** IPC is accepted only from the window's own top-level frame showing the renderer. */
function assertTrustedSender(event: IpcMainInvokeEvent) {
  const frame = event.senderFrame;

  if (!frame || frame !== event.sender.mainFrame || !isRendererUrl(frame.url)) {
    throw new Error("IPC from an untrusted frame");
  }
}

/** Opens the setting a failing check needs: a system settings URL of this platform only. */
async function openFix(type: DeviceCheckKind) {
  const fix = definitionFor(type, platform)?.fix;

  if (!fix) return;

  if (platform === "linux") {
    if (fix.settingsUrls.includes(GNOME_SCREEN_LOCK_HINT)) {
      execFile("/usr/bin/gnome-control-center", ["screen-lock"], () => {});
    }

    return;
  }

  const url = fix.settingsUrls.find((candidate) => isSettingsUrl(candidate, platform));

  if (url) await shell.openExternal(url);
}

ipcMain.handle(IPC_CHANNELS.GET_SNAPSHOT, (event) => {
  assertTrustedSender(event);

  return latest ?? agent.snapshot();
});

ipcMain.handle(IPC_CHANNELS.RUN_CHECKS_NOW, async (event) => {
  assertTrustedSender(event);
  await schedule.checkNow();
});

ipcMain.handle(IPC_CHANNELS.SIGN_IN, async (event) => {
  assertTrustedSender(event);
  await signIn();
});

ipcMain.handle(IPC_CHANNELS.CANCEL_SIGN_IN, (event) => {
  assertTrustedSender(event);
  agent.cancelSignIn();
});

const decodeCheckType = Schema.decodeUnknownOption(DeviceCheckKind);

ipcMain.handle(IPC_CHANNELS.OPEN_FIX, async (event, type) => {
  assertTrustedSender(event);

  const kind = Option.getOrNull(decodeCheckType(type));

  if (kind) await openFix(kind);
});

app.on("second-instance", () => showWindow());

// A tray app: closing the window keeps it running.
app.on("window-all-closed", () => {});

app.on("web-contents-created", (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
});

async function start() {
  await app.whenReady();

  if (platform === "macos") app.dock?.hide();

  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(allowsPermission(permission)),
  );
  session.defaultSession.setPermissionCheckHandler((_contents, permission) =>
    allowsPermission(permission),
  );
  // The renderer's files, from the bundle only, with its CSP.
  protocol.handle(RENDERER_SCHEME, async (request) => {
    const file = rendererFile(request.url, rendererRoot);

    if (file === null) return new Response(null, { status: 404 });

    const response = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(response.headers);

    headers.set("Content-Security-Policy", RENDERER_CSP);

    return new Response(response.body, { status: response.status, headers });
  });

  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: true });

  tray = new Tray(trayIcon(null));
  nativeTheme.on("updated", () => latest && updateTray(latest));

  const enrolled = await agent.load();

  if (enrolled) await schedule.start();
  else showWindow();

  startUpdater({ updater: autoUpdater, packaged: app.isPackaged, platform: process.platform, log });
}

void start();
