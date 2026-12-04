import type { AppUpdater } from "electron-updater";
import { thrownMessage } from "../shared/errors.ts";

/**
 * Updates through electron-updater (as the desktop app does, ADR 0046): 15 seconds after launch,
 * then every 4 hours, downloaded in the background and installed on quit. Only a packaged build
 * on macOS or Windows updates; a dev build never checks.
 */

export const FIRST_CHECK_MS = 15_000;

export const CHECK_EVERY_MS = 4 * 60 * 60_000;

export function startUpdater(input: {
  readonly updater: Pick<AppUpdater, "checkForUpdates" | "autoDownload" | "autoInstallOnAppQuit">;
  readonly packaged: boolean;
  readonly platform: NodeJS.Platform;
  readonly log: (message: string) => void;
  readonly setTimer?: (run: () => void, ms: number) => void;
  readonly setRepeat?: (run: () => void, ms: number) => void;
}) {
  if (!input.packaged || (input.platform !== "darwin" && input.platform !== "win32")) return false;

  const { updater } = input;

  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;

  const check = async () => {
    try {
      await updater.checkForUpdates();
    } catch (error) {
      input.log(`update check failed: ${thrownMessage(error)}`);
    }
  };

  const setTimer = input.setTimer ?? ((run, ms) => void setTimeout(run, ms));
  const setRepeat = input.setRepeat ?? ((run, ms) => void setInterval(run, ms));

  setTimer(() => void check(), FIRST_CHECK_MS);
  setRepeat(() => void check(), CHECK_EVERY_MS);

  return true;
}
