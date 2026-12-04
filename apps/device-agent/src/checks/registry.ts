import type { DevicePlatform } from "../shared/types.ts";
import { linuxAntivirus } from "./linux/antivirus.ts";
import { linuxDiskEncryption } from "./linux/disk-encryption.ts";
import { linuxFirewall } from "./linux/firewall.ts";
import { linuxScreenLock } from "./linux/screen-lock.ts";
import { macDiskEncryption } from "./macos/disk-encryption.ts";
import { macFirewall } from "./macos/firewall.ts";
import type { CheckDefinition } from "./types.ts";
import { windowsAntivirus } from "./windows/antivirus.ts";
import { windowsDiskEncryption } from "./windows/disk-encryption.ts";
import { windowsFirewall } from "./windows/firewall.ts";
import { windowsPasswordPolicy } from "./windows/password-policy.ts";
import { windowsScreenLock } from "./windows/screen-lock.ts";

/**
 * Every check this agent can run, on any platform.
 *
 * The order is the order the window lists a machine's checks in, which is the order of
 * `DEVICE_CHECK_TYPES`: what a person acts on first, and the same on every platform, so a PC and
 * a Mac read alike. A platform's set is exactly the checks that name it in `platforms`.
 */
export const CHECKS: readonly CheckDefinition[] = [
  macDiskEncryption,
  macFirewall,
  windowsDiskEncryption,
  windowsScreenLock,
  windowsPasswordPolicy,
  windowsFirewall,
  windowsAntivirus,
  linuxDiskEncryption,
  linuxScreenLock,
  linuxFirewall,
  linuxAntivirus,
];

export function checksFor(platform: DevicePlatform): CheckDefinition[] {
  return CHECKS.filter((check) => check.platforms.includes(platform));
}
