import {
  DESKTOP_BRIDGE_KEY,
  DESKTOP_IPC,
  DESKTOP_UPDATE_STATUSES,
  DESKTOP_UPDATE_TRACKS,
  type DesktopBridge,
  type DesktopHandoff,
  type DesktopUpdateState,
} from "@crm/core/desktop";
import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

const platform = (): DesktopBridge["platform"] =>
  process.platform === "darwin" || process.platform === "win32" ? process.platform : "linux";

/** Accepts only the exact shape main sends; anything else is a bug, not data to pass on. */
function isHandoff(value: unknown): value is DesktopHandoff {
  return (
    value instanceof Object &&
    "code" in value &&
    "verifier" in value &&
    String(value.code) === value.code &&
    String(value.verifier) === value.verifier
  );
}

const nullableString = (value: unknown): value is string | null =>
  value === null || String(value) === value;

const nullableNumber = (value: unknown): value is number | null =>
  value === null || Number.isFinite(value);

function isUpdateState(value: unknown): value is DesktopUpdateState {
  return (
    value instanceof Object &&
    "status" in value &&
    "track" in value &&
    "currentVersion" in value &&
    "version" in value &&
    "percent" in value &&
    "checkedAt" in value &&
    "message" in value &&
    DESKTOP_UPDATE_STATUSES.some((status) => status === value.status) &&
    DESKTOP_UPDATE_TRACKS.some((track) => track === value.track) &&
    String(value.currentVersion) === value.currentVersion &&
    nullableString(value.version) &&
    nullableNumber(value.percent) &&
    nullableNumber(value.checkedAt) &&
    nullableString(value.message)
  );
}

async function invokeUpdateState(channel: string, ...args: readonly string[]) {
  const state: unknown = await ipcRenderer.invoke(channel, ...args);

  if (!isUpdateState(state)) throw new Error("Desktop updates returned an invalid state");

  return state;
}

const bridge: DesktopBridge = {
  platform: platform(),
  updateState: () => invokeUpdateState(DESKTOP_IPC.updateState),
  onUpdateState(listener) {
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- the IPC boundary; isUpdateState parses it.
    const handler = (_event: IpcRendererEvent, state: unknown) => {
      if (isUpdateState(state)) listener(state);
    };

    ipcRenderer.on(DESKTOP_IPC.updateChanged, handler);

    return () => {
      ipcRenderer.off(DESKTOP_IPC.updateChanged, handler);
    };
  },
  checkForUpdates: () => invokeUpdateState(DESKTOP_IPC.checkForUpdates),
  installUpdate() {
    ipcRenderer.send(DESKTOP_IPC.installUpdate);
  },
  setUpdateTrack: (track) => invokeUpdateState(DESKTOP_IPC.setUpdateTrack, track),
  async signInWithGoogle() {
    const handoff: unknown = await ipcRenderer.invoke(DESKTOP_IPC.signInWithGoogle);

    if (!isHandoff(handoff)) throw new Error("Desktop sign-in returned an invalid result");

    return handoff;
  },
  prepareSlack: () => ipcRenderer.invoke(DESKTOP_IPC.prepareSlack),
  authorizeSlack: (state, url) => ipcRenderer.invoke(DESKTOP_IPC.authorizeSlack, state, url),
  startBrowserRelay: (chatId, sessionId) =>
    ipcRenderer.invoke(DESKTOP_IPC.startBrowserRelay, chatId, sessionId),
  browserCookieSource: () => ipcRenderer.invoke(DESKTOP_IPC.browserCookieSource),
  browserCookieSites: () => ipcRenderer.invoke(DESKTOP_IPC.browserCookieSites),
  openPrivacySettings() {
    ipcRenderer.send(DESKTOP_IPC.openPrivacySettings);
  },
  importBrowserCookies: (chatId, sessionId, sites) =>
    ipcRenderer.invoke(DESKTOP_IPC.importBrowserCookies, chatId, sessionId, sites),
  haptic() {
    ipcRenderer.send(DESKTOP_IPC.haptic);
  },
};

contextBridge.exposeInMainWorld(DESKTOP_BRIDGE_KEY, bridge);
