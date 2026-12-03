import {
  desktopBridge,
  type DesktopUpdateState,
  type DesktopUpdateTrack,
} from "@comp/core/desktop";
import { mutationOptions } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

/*
 * The desktop app's own update (ADR 0046), pushed from the main process. The web app deploys on
 * its own, so it may run in an older desktop build without an updater: then this stays null.
 */
let current: DesktopUpdateState | null = null;
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | undefined;

function set(state: DesktopUpdateState) {
  current = state;

  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  const bridge = desktopBridge();

  if (!bridge || !("onUpdateState" in bridge)) return () => undefined;

  listeners.add(listener);

  if (!unsubscribe) {
    unsubscribe = bridge.onUpdateState(set);
    // A pushed state may arrive first; it is newer than this answer.
    void bridge.updateState().then(
      (state) => {
        if (!current) set(state);

        return state;
      },
      () => undefined,
    );
  }

  return () => {
    listeners.delete(listener);

    if (listeners.size) return;

    unsubscribe?.();
    unsubscribe = undefined;
  };
}

/** The desktop app's update state; null in a browser or an older desktop build. */
export function useDesktopUpdate() {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
}

export const checkForUpdatesMutation = mutationOptions({
  mutationKey: ["desktop", "updates", "check"],
  mutationFn: async () => {
    const bridge = desktopBridge();

    if (!bridge || !("checkForUpdates" in bridge))
      throw new Error("Updates are only available in the desktop app.");

    return bridge.checkForUpdates();
  },
  onSuccess: set,
});

/** Whether this desktop build can switch tracks; builds before ADR 0051 can't. */
export function canChooseUpdateTrack() {
  const bridge = desktopBridge();

  return Boolean(bridge && "setUpdateTrack" in bridge);
}

export const setUpdateTrackMutation = mutationOptions({
  mutationKey: ["desktop", "updates", "track"],
  mutationFn: async (track: DesktopUpdateTrack) => {
    const bridge = desktopBridge();

    if (!bridge || !("setUpdateTrack" in bridge))
      throw new Error("Update Comp AI to choose between Stable and Nightly.");

    return bridge.setUpdateTrack(track);
  },
  onSuccess: set,
});

/** Quits and installs the downloaded update. */
export function installDesktopUpdate() {
  desktopBridge()?.installUpdate();
}

/** One line for where the update stands. */
export function describeDesktopUpdate(state: DesktopUpdateState) {
  switch (state.status) {
    case "disabled":
    case "error":
      return state.message ?? "Updates aren't available.";
    case "idle":
      return "Comp AI checks for updates automatically.";
    case "checking":
      return "Checking for updates…";
    case "up-to-date":
      return "You're on the latest version.";
    case "available":
      return `Version ${state.version} is available.`;
    case "downloading":
      return `Downloading version ${state.version}… ${state.percent ?? 0}%`;
    case "downloaded":
      return `Version ${state.version} is ready. Restart to finish updating.`;
  }
}
