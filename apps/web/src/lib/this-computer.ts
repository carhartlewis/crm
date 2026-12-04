import {
  type DesktopBridge,
  desktopBridge,
  type DeviceChecksAccount,
  type DeviceChecksBridge,
  type DeviceChecksState,
} from "@comp/core/desktop";
import { useSyncExternalStore } from "react";
import { relativeTime } from "./record-format.ts";

/*
 * This computer's device checks, as the desktop app's main process reports them (ADR 0056). The
 * desktop app is Comp AI with device checks, so inside it the Devices tab shows where this
 * computer stands instead of asking the person to download anything.
 */

/** Where the Devices tab runs: inside the desktop app's device checks, or anywhere else. */
export type DevicesPlace = "desktop" | "browser";

/**
 * "desktop" when the bridge (`desktopBridge()`) has device checks; a browser, or a desktop build
 * from before them, is "browser".
 */
export const devicesPlace = (
  bridge: Pick<DesktopBridge, "deviceChecks"> | undefined,
): DevicesPlace => (bridge?.deviceChecks ? "desktop" : "browser");

/**
 * Main's state for the Devices tab, read with `useSyncExternalStore`. It subscribes while read; a
 * browser, or a desktop build without `state`/`onState`, stays null.
 */
export function createThisComputerStore(readBridge: () => DeviceChecksBridge | undefined) {
  let current: DeviceChecksState | null = null;
  const listeners = new Set<() => void>();
  let unsubscribe: (() => void) | undefined;

  const set = (state: DeviceChecksState) => {
    current = state;

    for (const listener of listeners) listener();
  };

  return {
    subscribe(listener: () => void) {
      const bridge = readBridge();

      if (!bridge?.onState || !bridge.state) return () => undefined;

      listeners.add(listener);

      if (!unsubscribe) {
        let pushed = false;

        unsubscribe = bridge.onState((state) => {
          pushed = true;
          set(state);
        });
        // A pushed state may arrive first; it is newer than this answer.
        void bridge.state().then(
          (state) => {
            if (!pushed) set(state);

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
    },
    snapshot: () => current,
  };
}

const thisComputer = createThisComputerStore(() => desktopBridge()?.deviceChecks);

/** This computer's device checks; null in a browser, an older build, or before main answers. */
export function useThisComputer() {
  return useSyncExternalStore(thisComputer.subscribe, thisComputer.snapshot, () => null);
}

/** What the Devices tab says, and whether it offers the desktop app. */
export interface DevicesTabCopy {
  /** The list's text when the person has no devices. */
  readonly empty: string;
  /** A line about this computer above the list: inside the desktop app, on your own sheet. */
  readonly thisComputer: string | null;
  /** Offer the desktop app download: only in a browser, on your own sheet, with no devices. */
  readonly download: boolean;
}

const REPORTS = "This computer reports its checks while Comp AI is open.";

/** The desktop app as the browser describes it: the same Comp AI, with device checks. */
export const DESKTOP_DEVICE_HINT =
  "Comp AI for desktop is this app on your computer, with device checks. Sign in there and it checks the computer's security settings, such as disk encryption and the firewall.";

const sameAccount = (a: DeviceChecksAccount | null, b: DeviceChecksAccount) =>
  a?.userId === b.userId && a.workspaceId === b.workspaceId;

/** One line for where this computer's checks stand, for the signed-in `viewer`. */
export function thisComputerLine(
  state: DeviceChecksState | null,
  viewer: DeviceChecksAccount,
  now: number,
) {
  if (!state) return REPORTS;

  switch (state.status) {
    case "off":
      return state.message ?? "Device checks are off in this build of Comp AI.";
    case "signed-out":
      return REPORTS;
    case "unavailable":
      return sameAccount(state.account, viewer)
        ? `This computer can't report its checks. ${state.message ?? ""}`.trim()
        : REPORTS;
    case "enrolling":
      return sameAccount(state.account, viewer)
        ? `Adding this computer to your devices. ${REPORTS}`
        : REPORTS;
    case "enrolled": {
      if (!sameAccount(state.account, viewer)) return REPORTS;

      const checked = relativeTime(
        state.checkedInAt === null ? null : new Date(state.checkedInAt).toISOString(),
        now,
      );

      const line = checked
        ? `${REPORTS} Last checked in ${checked === "now" ? "just now" : checked}.`
        : `${REPORTS} Its first check runs shortly.`;

      // An enrolled computer that can't keep its token says so (no keystore, ADR 0056).
      return state.message ? `${line} ${state.message}` : line;
    }
  }
}

/**
 * The Devices tab's copy. Inside the desktop app it never asks anyone to install it: your own
 * sheet says where this computer stands, someone else's shows their devices or "No devices yet."
 * Only a browser offers the download, as the same Comp AI with device checks.
 */
export function devicesTabCopy(input: {
  readonly place: DevicesPlace;
  /** The sheet is the viewer's own person. */
  readonly own: boolean;
  readonly hasDevices: boolean;
  readonly state: DeviceChecksState | null;
  readonly viewer: DeviceChecksAccount;
  readonly now: number;
}): DevicesTabCopy {
  if (input.place === "desktop") {
    if (!input.own) return { empty: "No devices yet.", thisComputer: null, download: false };

    return {
      empty:
        input.state?.status === "enrolling"
          ? "No devices yet. This computer shows here once it's added."
          : "No devices yet.",
      thisComputer: thisComputerLine(input.state, input.viewer, input.now),
      download: false,
    };
  }

  if (!input.own)
    return {
      empty: "No devices yet. They show once this person signs in to Comp AI for desktop.",
      thisComputer: null,
      download: false,
    };

  return {
    empty: `No devices yet. ${DESKTOP_DEVICE_HINT}`,
    thisComputer: null,
    download: !input.hasDevices,
  };
}
