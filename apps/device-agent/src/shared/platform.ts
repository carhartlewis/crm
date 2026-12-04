import type { DevicePlatform } from "@comp/core/compliance";

/**
 * Maps a Node or Electron `process.platform` value onto the agent's platform names. The agent is
 * built for macOS, Windows and Linux only; anything else answers `macos`, and the API refuses a
 * device whose checks it cannot read anyway.
 */
export function toDevicePlatform(nodePlatform: string): DevicePlatform {
  if (nodePlatform === "win32") return "windows";

  if (nodePlatform === "linux") return "linux";

  return "macos";
}

/** How the window, the menu and the logs name a platform to a person. */
export const PLATFORM_LABELS: Readonly<Record<DevicePlatform, string>> = {
  macos: "Mac",
  windows: "Windows PC",
  linux: "Linux device",
};
