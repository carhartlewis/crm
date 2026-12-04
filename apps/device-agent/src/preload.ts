import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import {
  type AgentSnapshot,
  type DeviceAgentBridge,
  type DeviceCheckType,
  IPC_CHANNELS,
} from "./shared/types.ts";

/**
 * The renderer's only door to main: a few typed calls, never `ipcRenderer` itself. Main checks
 * that every call comes from the window's own top-level frame.
 */

const bridge: DeviceAgentBridge = {
  getSnapshot: () => ipcRenderer.invoke(IPC_CHANNELS.GET_SNAPSHOT),
  runChecksNow: () => ipcRenderer.invoke(IPC_CHANNELS.RUN_CHECKS_NOW),
  signIn: () => ipcRenderer.invoke(IPC_CHANNELS.SIGN_IN),
  cancelSignIn: () => ipcRenderer.invoke(IPC_CHANNELS.CANCEL_SIGN_IN),
  openFix: (type: DeviceCheckType) => ipcRenderer.invoke(IPC_CHANNELS.OPEN_FIX, type),
  onSnapshot: (callback) => {
    const listener = (_event: IpcRendererEvent, snapshot: AgentSnapshot) => callback(snapshot);

    ipcRenderer.on(IPC_CHANNELS.SNAPSHOT_CHANGED, listener);

    return () => {
      ipcRenderer.removeListener(IPC_CHANNELS.SNAPSHOT_CHANGED, listener);
    };
  },
};

contextBridge.exposeInMainWorld("deviceAgent", bridge);
