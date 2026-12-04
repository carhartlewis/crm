import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { hostname as hostnameOf, release as releaseOf } from "node:os";
import { execRunner, windowsSystemRoot, type ExecRunner } from "./checks/exec.ts";
import { toDevicePlatform } from "./shared/platform.ts";
import type { DeviceInfo, DevicePlatform } from "./shared/types.ts";

/**
 * The facts the pairing exchange and the device row describe, read per platform.
 *
 * Every probe is local and quick. A stuck one must not hold the checks, and an optional fact that
 * cannot be read is left out rather than sent as a guess. The hardware identity is the exception:
 * it is required, and pairing refuses without it (as it does on a Mac without its
 * `IOPlatformUUID`).
 */

/** Every probe is local and quick. A stuck one must not hold the checks. */
const PROBE_TIMEOUT_MS = 5000;

/** The macOS probes, unchanged from the Mac-only device agent. */
export const PROBES = {
  scutil: "/usr/sbin/scutil",
  swVers: "/usr/bin/sw_vers",
  sysctl: "/usr/sbin/sysctl",
  systemProfiler: "/usr/sbin/system_profiler",
  ioreg: "/usr/sbin/ioreg",
} as const;

/**
 * Windows PowerShell under the system root, so a Windows installed on another drive still runs
 * its probes. The path is absolute; a PATH entry can never choose the interpreter.
 */
export function powershellPath(root: string = windowsSystemRoot()): string {
  return `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
}

const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-Command"] as const;

/** The Windows facts the identity and the name come from. */
export const WINDOWS_PROBES = {
  productUuid: "(Get-CimInstance Win32_ComputerSystemProduct | Select-Object -ExpandProperty UUID)",
  computerName: "(Get-CimInstance Win32_ComputerSystem | Select-Object -ExpandProperty Name)",
  installFileTime: "(Get-CimInstance Win32_OperatingSystem).InstallDate.ToFileTimeUtc()",
} as const;

/** Where Linux keeps its hardware identity. */
export const LINUX_PRODUCT_UUID_PATH = "/sys/class/dmi/id/product_uuid";

export const LINUX_MACHINE_ID_PATH = "/etc/machine-id";

/**
 * The fixed salt mixed into a hashed identity, so the digest cannot be compared with the same
 * machine-id hashed elsewhere. It is not a secret: it never leaves this build.
 */
// The salts keep the device agent's name: a new salt would give every enrolled computer a new key.
export const LINUX_MACHINE_ID_SALT = "comp-ai-device-agent/machine-id/v1";

/** The same salt for the Windows fallback identity (computer name + install time). */
export const WINDOWS_IDENTITY_SALT = "comp-ai-device-agent/windows-install/v1";

/** A canonical UUID: 8-4-4-4-12 hex characters. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The placeholder UUIDs firmware and hypervisors hand out when they have no identity. Every
 * machine with one would share a key, so they are treated as "could not be read".
 */
const PLACEHOLDER_UUID = /^(?:0{8}-0{4}-0{4}-0{4}-0{12}|f{8}-f{4}-f{4}-f{4}-f{12})$/i;

/** The API's caps on the facts it stores. */
const NAME_MAX = 200;

const HOSTNAME_MAX = 255;

const OS_VERSION_MAX = 255;

const HARDWARE_UUID_MAX = 200;

type ReadTextFile = (path: string) => Promise<string>;

const readTextFile: ReadTextFile = (path) => readFile(path, "utf8");

async function probe(
  exec: ExecRunner,
  command: string,
  args: readonly string[],
): Promise<string | undefined> {
  const outcome = await exec(command, args, { timeoutMs: PROBE_TIMEOUT_MS });

  // Optional facts. A missing one is left out rather than sent as a guess.
  if (outcome.error !== undefined) return undefined;
  const output = outcome.stdout.trim();

  return output === "" ? undefined : output;
}

function powershell(exec: ExecRunner, script: string): Promise<string | undefined> {
  return probe(exec, powershellPath(), [...POWERSHELL_ARGS, script]);
}

async function readOptional(read: ReadTextFile, path: string): Promise<string | undefined> {
  try {
    return await read(path);
  } catch {
    // Missing, unreadable or refused by the OS: the caller falls back.
    return undefined;
  }
}

function clamp(value: string, limit: number): string {
  return value.length > limit ? value.slice(0, limit) : value;
}

/**
 * The serial number from `system_profiler`.
 *
 * Newer macOS writes `Serial Number (system): C02…` and older `Serial Number: C02…`, so the
 * value is the last token of the line rather than a fixed column.
 */
export function parseSerialNumber(output: string): string | undefined {
  for (const line of output.split("\n")) {
    const trimmed = line.trim();

    if (!trimmed.startsWith("Serial Number")) continue;
    const value = trimmed.split(/\s+/).at(-1);

    if (value !== undefined && value !== "") return value;
  }

  return undefined;
}

/** The IOPlatformUUID from `ioreg -rd1 -c IOPlatformExpertDevice`. */
export function parsePlatformUuid(output: string): string | null {
  return /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(output)?.[1] ?? null;
}

/** A canonical UUID, or null for anything else and for a placeholder identity. */
export function normalizeUuid(value: string): string | null {
  const trimmed = value.trim();

  if (!UUID.test(trimmed) || PLACEHOLDER_UUID.test(trimmed)) return null;

  return trimmed;
}

/** The first canonical UUID in `Win32_ComputerSystemProduct.UUID`, or null. */
export function parseWindowsProductUuid(output: string): string | null {
  for (const line of output.split(/\r?\n/)) {
    const value = normalizeUuid(line);

    if (value !== null) return value;
  }

  return null;
}

/** The first real line of a scalar PowerShell answer: a computer name, never `null`. */
export function parseComputerName(output: string): string | undefined {
  for (const line of output.split(/\r?\n/)) {
    const value = line.trim();

    if (value !== "" && value.toLowerCase() !== "null") return clamp(value, NAME_MAX);
  }

  return undefined;
}

/** A Windows FILETIME: the install date in a locale-independent number. */
export function parseInstallFileTime(output: string): string | undefined {
  const value = output.trim();

  return /^\d{10,20}$/.test(value) ? value : undefined;
}

/**
 * The fallback Windows identity: the computer name and the OS install time, hashed.
 *
 * The hash is stable for one installation and different for the next, so a renamed machine keeps
 * its identity. It is never a hardware UUID, and the pairing row says so only by its value.
 */
export function windowsFallbackIdentity(name: string, installFileTime: string): string {
  return createHash("sha256")
    .update(`${name}\n${installFileTime}\n${WINDOWS_IDENTITY_SALT}`)
    .digest("hex");
}

/**
 * The hashed Linux machine-id, the fallback when the firmware exposes no product UUID.
 *
 * The raw `/etc/machine-id` never leaves the process: it is a stable identifier of the
 * installation, not a secret, but hashing it with a fixed salt keeps it out of the API, the
 * logs and every evidence row.
 */
export function linuxMachineIdHash(machineId: string): string {
  return createHash("sha256").update(`${machineId.trim()}\n${LINUX_MACHINE_ID_SALT}`).digest("hex");
}

/** The product UUID, or the hashed machine-id when there is none. */
export async function readLinuxIdentity(read: ReadTextFile = readTextFile): Promise<string | null> {
  const productUuid = await readOptional(read, LINUX_PRODUCT_UUID_PATH);

  const normalized = productUuid === undefined ? null : normalizeUuid(productUuid);

  if (normalized !== null) return clamp(normalized, HARDWARE_UUID_MAX);

  const machineId = await readOptional(read, LINUX_MACHINE_ID_PATH);

  if (machineId === undefined || machineId.trim() === "") return null;

  return linuxMachineIdHash(machineId);
}

/**
 * The Windows identity: the hardware UUID, or the hashed computer name and install time.
 *
 * A value that cannot be read is null, and pairing then refuses, exactly as it does on a Mac
 * whose `IOPlatformUUID` is missing.
 */
export function windowsIdentity({
  uuid,
  computerName,
  installFileTime,
}: {
  uuid: string | undefined;
  computerName: string | undefined;
  installFileTime: string | undefined;
}): string | null {
  const normalized = uuid === undefined ? null : parseWindowsProductUuid(uuid);

  if (normalized !== null) return clamp(normalized, HARDWARE_UUID_MAX);

  const name = computerName === undefined ? undefined : parseComputerName(computerName);

  const install = installFileTime === undefined ? undefined : parseInstallFileTime(installFileTime);

  if (name === undefined || install === undefined) return null;

  return windowsFallbackIdentity(name, install);
}

/** A platform's OS version string, or undefined when the probe failed. */
function releaseVersion(release: () => string): string | undefined {
  const version = release().trim();

  return version === "" ? undefined : clamp(version, OS_VERSION_MAX);
}

/** The facts that do not change while the app runs, per platform. */
async function readFacts(
  platform: DevicePlatform,
  exec: ExecRunner,
  hostname: () => string,
  release: () => string,
  read: ReadTextFile,
): Promise<Omit<DeviceInfo, "osVersion">> {
  if (platform === "windows") {
    const [uuid, computerName, installFileTime] = await Promise.all([
      powershell(exec, WINDOWS_PROBES.productUuid),
      powershell(exec, WINDOWS_PROBES.computerName),
      powershell(exec, WINDOWS_PROBES.installFileTime),
    ]);

    const name = computerName === undefined ? undefined : parseComputerName(computerName);

    return {
      name: clamp(name ?? hostname(), NAME_MAX),
      hostname: clamp(hostname(), HOSTNAME_MAX),
      platform,
      hardwareUuid: windowsIdentity({ uuid, computerName, installFileTime }),
    };
  }

  if (platform === "linux") {
    return {
      name: clamp(hostname(), NAME_MAX),
      hostname: clamp(hostname(), HOSTNAME_MAX),
      platform,
      hardwareUuid: await readLinuxIdentity(read),
    };
  }

  const [name, model, profile, platformUuid] = await Promise.all([
    probe(exec, PROBES.scutil, ["--get", "ComputerName"]),
    probe(exec, PROBES.sysctl, ["-n", "hw.model"]),
    probe(exec, PROBES.systemProfiler, ["SPHardwareDataType"]),
    probe(exec, PROBES.ioreg, ["-rd1", "-c", "IOPlatformExpertDevice"]),
  ]);

  const facts: Omit<DeviceInfo, "osVersion"> = {
    name: clamp(name ?? hostname(), NAME_MAX),
    hostname: clamp(hostname(), HOSTNAME_MAX),
    platform,
    hardwareUuid: platformUuid === undefined ? null : parsePlatformUuid(platformUuid),
  };

  if (model !== undefined) facts.hardwareModel = model;

  const serial = profile === undefined ? undefined : parseSerialNumber(profile);

  if (serial !== undefined) facts.serialNumber = serial;

  return facts;
}

const staticFacts = new Map<DevicePlatform, Promise<Omit<DeviceInfo, "osVersion">>>();

function readStaticFacts(
  platform: DevicePlatform,
  exec: ExecRunner,
  hostname: () => string,
  release: () => string,
  read: ReadTextFile,
  fresh: boolean,
): Promise<Omit<DeviceInfo, "osVersion">> {
  if (!fresh) {
    const cached = staticFacts.get(platform);

    if (cached !== undefined) return cached;
  }

  const pending = readFacts(platform, exec, hostname, release, read);

  staticFacts.set(platform, pending);

  // A failed hardware ID read is retried on the next call rather than cached for the session.
  void pending.then((facts) => {
    if (facts.hardwareUuid === null && staticFacts.get(platform) === pending)
      staticFacts.delete(platform);

    return facts;
  });

  return pending;
}

export interface DeviceInfoOptions {
  exec?: ExecRunner;
  /** Defaults to this process's platform. Specs pass each platform explicitly. */
  platform?: DevicePlatform;
  /** Linux identity reads. Specs pass fixtures instead of the real files. */
  readFile?: ReadTextFile;
  hostname?: () => string;
  release?: () => string;
  /** Read fresh facts; specs use it so one fixture is never served from another's cache. */
  fresh?: boolean;
}

/** The OS version for a check-in, or undefined when the probe failed. */
async function readOSVersion(
  exec: ExecRunner,
  platform: DevicePlatform,
  release: () => string,
): Promise<string | undefined> {
  if (platform === "windows" || platform === "linux") return releaseVersion(release);

  return (await probe(exec, PROBES.swVers, ["-productVersion"]))?.slice(0, OS_VERSION_MAX);
}

/** The OS version for a check-in, or undefined when the probe failed. */
export function getCurrentOSVersion(
  exec: ExecRunner = execRunner,
  platform: DevicePlatform = toDevicePlatform(process.platform),
): Promise<string | undefined> {
  return readOSVersion(exec, platform, releaseOf);
}

/** Everything the pairing exchange and the device row describe. */
export async function getDeviceInfo(options: DeviceInfoOptions = {}): Promise<DeviceInfo> {
  const exec = options.exec ?? execRunner;
  const platform = options.platform ?? toDevicePlatform(process.platform);
  const hostname = options.hostname ?? hostnameOf;
  const release = options.release ?? releaseOf;
  const read = options.readFile ?? readTextFile;

  const [facts, osVersion] = await Promise.all([
    readStaticFacts(platform, exec, hostname, release, read, options.fresh === true),
    readOSVersion(exec, platform, release),
  ]);

  // The pairing DTO requires a version. A failed probe still pairs; it just reports Unknown.
  return { ...facts, osVersion: osVersion ?? "Unknown" };
}
