import {
  DESKTOP_BRIDGE_KEY,
  DESKTOP_IPC,
  DESKTOP_UPDATE_STATUSES,
  DESKTOP_UPDATE_TRACKS,
  type DesktopBridge,
  type DesktopHandoff,
  type DesktopUpdateState,
  type DeviceChecksBridge,
  type NativeBrowserBridge,
  type NativeChat,
} from "@comp/core/desktop";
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

const isBoolean = (value: unknown): value is boolean => value === true || value === false;

function isNativeTab(value: unknown): value is NativeChat["tabs"][number] {
  return (
    value instanceof Object &&
    "id" in value &&
    "url" in value &&
    "title" in value &&
    "agent" in value &&
    String(value.id) === value.id &&
    String(value.url) === value.url &&
    String(value.title) === value.title &&
    isBoolean(value.agent)
  );
}

/** A chat browser main sent: its partition and tabs, checked field by field. */
function isNativeChat(value: unknown): value is NativeChat {
  return (
    value instanceof Object &&
    "partition" in value &&
    "tabs" in value &&
    "cookiesImported" in value &&
    String(value.partition) === value.partition &&
    isBoolean(value.cookiesImported) &&
    Array.isArray(value.tabs) &&
    value.tabs.every(isNativeTab)
  );
}

const nativeBrowser: NativeBrowserBridge = {
  onChat(listener) {
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- the IPC boundary; isNativeChat parses it.
    const handler = (_event: IpcRendererEvent, chat: unknown, state: unknown) => {
      if (String(chat) === chat && (state === null || isNativeChat(state))) listener(chat, state);
    };

    ipcRenderer.on(DESKTOP_IPC.nativeChat, handler);

    return () => {
      ipcRenderer.off(DESKTOP_IPC.nativeChat, handler);
    };
  },
  async chats() {
    const chats: unknown = await ipcRenderer.invoke(DESKTOP_IPC.nativeChats);

    if (!(chats instanceof Object)) return {};

    return Object.fromEntries(Object.entries(chats).filter(([, state]) => isNativeChat(state)));
  },
  openTab: (chat, url) => ipcRenderer.invoke(DESKTOP_IPC.nativeOpenTab, chat, url),
  closeTab: (chat, tab) => ipcRenderer.invoke(DESKTOP_IPC.nativeCloseTab, chat, tab),
  registerTab: (chat, tab, webContentsId) =>
    ipcRenderer.invoke(DESKTOP_IPC.nativeRegisterTab, chat, tab, webContentsId),
  clearCookies: (partition) => ipcRenderer.invoke(DESKTOP_IPC.nativeClearCookies, partition),
};

/** Device checks (ADR 0056): the window says who is signed in and hands main enrolment codes. */
const deviceChecks: DeviceChecksBridge = {
  setAccount(account) {
    ipcRenderer.send(
      DESKTOP_IPC.deviceChecksAccount,
      account ? { userId: account.userId, workspaceId: account.workspaceId } : null,
    );
  },
  onCodeRequest(listener) {
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- the IPC boundary; checked below.
    const handler = (_event: IpcRendererEvent, challenge: unknown) => {
      if (String(challenge) === challenge) listener(challenge);
    };

    ipcRenderer.on(DESKTOP_IPC.deviceChecksCodeRequest, handler);

    return () => {
      ipcRenderer.off(DESKTOP_IPC.deviceChecksCodeRequest, handler);
    };
  },
  enrol: (challenge, code) => ipcRenderer.invoke(DESKTOP_IPC.deviceChecksEnrol, challenge, code),
};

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
  startBrowserRelay: (chatId, sessionId, partition) =>
    ipcRenderer.invoke(DESKTOP_IPC.startBrowserRelay, chatId, sessionId, partition),
  browserCookieSource: () => ipcRenderer.invoke(DESKTOP_IPC.browserCookieSource),
  browserCookieSites: () => ipcRenderer.invoke(DESKTOP_IPC.browserCookieSites),
  openPrivacySettings() {
    ipcRenderer.send(DESKTOP_IPC.openPrivacySettings);
  },
  importBrowserCookies: (chatId, sessionId, sites, partition) =>
    ipcRenderer.invoke(DESKTOP_IPC.importBrowserCookies, chatId, sessionId, sites, partition),
  nativeBrowser,
  deviceChecks,
  haptic() {
    ipcRenderer.send(DESKTOP_IPC.haptic);
  },
};

contextBridge.exposeInMainWorld(DESKTOP_BRIDGE_KEY, bridge);
