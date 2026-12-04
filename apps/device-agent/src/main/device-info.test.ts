import { describe, expect, it } from "bun:test";
import { release } from "node:os";
import type { ExecRunner } from "../checks/exec.ts";
import {
  getCurrentOSVersion,
  getDeviceInfo,
  LINUX_MACHINE_ID_PATH,
  LINUX_PRODUCT_UUID_PATH,
  linuxMachineIdHash,
  normalizeUuid,
  parseComputerName,
  parseInstallFileTime,
  parsePlatformUuid,
  parseSerialNumber,
  parseWindowsProductUuid,
  powershellPath,
  windowsFallbackIdentity,
} from "./device-info.ts";

const MAC_UUID = "8F0C2E1A-1B2C-4D3E-8F90-123456789ABC";

const WINDOWS_UUID = "4C4C4544-0058-4A10-8052-CAC04F4E4B32";

/** An ExecRunner that answers each command line with a fixed output. */
function fakeExec(answers: Record<string, string>): ExecRunner {
  return (command, args) => {
    const key = `${command} ${args.join(" ")}`;
    const stdout = answers[key];

    if (stdout === undefined) {
      return Promise.resolve({
        exitCode: null,
        stdout: "",
        stderr: "",
        durationMs: 1,
        error: "not_found" as const,
      });
    }

    return Promise.resolve({
      exitCode: 0,
      stdout,
      stderr: "",
      durationMs: 1,
    });
  };
}

function powershell(script: string): string {
  return `${powershellPath()} -NoProfile -NonInteractive -Command ${script}`;
}

function files(contents: Record<string, string>) {
  return (path: string): Promise<string> => {
    const value = contents[path];

    return value === undefined ? Promise.reject(new Error("ENOENT")) : Promise.resolve(value);
  };
}

const WINDOWS_UUID_SCRIPT =
  "(Get-CimInstance Win32_ComputerSystemProduct | Select-Object -ExpandProperty UUID)";

const WINDOWS_NAME_SCRIPT =
  "(Get-CimInstance Win32_ComputerSystem | Select-Object -ExpandProperty Name)";

const WINDOWS_INSTALL_SCRIPT =
  "(Get-CimInstance Win32_OperatingSystem).InstallDate.ToFileTimeUtc()";

describe("macOS facts", () => {
  it("keeps the existing probes", async () => {
    const exec = fakeExec({
      "/usr/sbin/scutil --get ComputerName": "Ada's Mac\n",
      "/usr/sbin/sysctl -n hw.model": "MacBookPro18,1\n",
      "/usr/sbin/system_profiler SPHardwareDataType":
        "      Serial Number (system): C02ABCDEFGHI\n",
      "/usr/sbin/ioreg -rd1 -c IOPlatformExpertDevice": `"IOPlatformUUID" = "${MAC_UUID}"\n`,
      "/usr/bin/sw_vers -productVersion": "14.6.1\n",
    });

    const info = await getDeviceInfo({
      exec,
      platform: "macos",
      hostname: () => "ada-mac",
      fresh: true,
    });

    expect(info).toEqual({
      name: "Ada's Mac",
      hostname: "ada-mac",
      platform: "macos",
      osVersion: "14.6.1",
      hardwareModel: "MacBookPro18,1",
      serialNumber: "C02ABCDEFGHI",
      hardwareUuid: MAC_UUID,
    });
  });

  it("still pairs without a readable hardware UUID and reports Unknown for the OS", async () => {
    const info = await getDeviceInfo({
      exec: fakeExec({}),
      platform: "macos",
      hostname: () => "ada-mac",
      fresh: true,
    });

    expect(info.hardwareUuid).toBeNull();
    expect(info.name).toBe("ada-mac");
    expect(info.osVersion).toBe("Unknown");
  });

  it("parses both serial number columns and the ioreg UUID", () => {
    expect(parseSerialNumber("Serial Number: C02OLD\n")).toBe("C02OLD");
    expect(parseSerialNumber("Serial Number (system): C02NEW\n")).toBe("C02NEW");
    expect(parsePlatformUuid(`"IOPlatformUUID" = "${MAC_UUID}"`)).toBe(MAC_UUID);
    expect(parsePlatformUuid("nothing")).toBeNull();
  });
});

describe("Windows facts", () => {
  it("reads the CIM UUID, the computer name and the OS release", async () => {
    const exec = fakeExec({
      [powershell(WINDOWS_UUID_SCRIPT)]: `${WINDOWS_UUID}\r\n`,
      [powershell(WINDOWS_NAME_SCRIPT)]: "FIN-LAPTOP-07\r\n",
      [powershell(WINDOWS_INSTALL_SCRIPT)]: "133700000000000000\r\n",
    });

    const info = await getDeviceInfo({
      exec,
      platform: "windows",
      hostname: () => "fin-laptop",
      release: () => "10.0.22631",
      fresh: true,
    });

    expect(info).toEqual({
      name: "FIN-LAPTOP-07",
      hostname: "fin-laptop",
      platform: "windows",
      osVersion: "10.0.22631",
      hardwareUuid: WINDOWS_UUID,
    });
  });

  it("falls back to a salted hash of the name and install time", async () => {
    const exec = fakeExec({
      [powershell(WINDOWS_UUID_SCRIPT)]: "00000000-0000-0000-0000-000000000000\r\n",
      [powershell(WINDOWS_NAME_SCRIPT)]: "FIN-LAPTOP-07\r\n",
      [powershell(WINDOWS_INSTALL_SCRIPT)]: "133700000000000000\r\n",
    });

    const info = await getDeviceInfo({
      exec,
      platform: "windows",
      hostname: () => "fin-laptop",
      release: () => "10.0.22631",
      fresh: true,
    });

    expect(info.hardwareUuid).toBe(windowsFallbackIdentity("FIN-LAPTOP-07", "133700000000000000"));
    expect(info.hardwareUuid).toHaveLength(64);
  });

  it("leaves the identity null when neither the UUID nor the fallback can be read", async () => {
    const exec = fakeExec({
      [powershell(WINDOWS_UUID_SCRIPT)]: "\r\n",
      [powershell(WINDOWS_NAME_SCRIPT)]: "FIN-LAPTOP-07\r\n",
    });

    const info = await getDeviceInfo({
      exec,
      platform: "windows",
      hostname: () => "fin-laptop",
      release: () => "10.0.22631",
      fresh: true,
    });

    expect(info.hardwareUuid).toBeNull();
  });

  it("parses only canonical, non-placeholder UUIDs and the install time", () => {
    expect(parseWindowsProductUuid(`\r\n${WINDOWS_UUID}\r\n`)).toBe(WINDOWS_UUID);
    expect(parseWindowsProductUuid("FFFFFFFF-FFFF-FFFF-FFFF-FFFFFFFFFFFF")).toBeNull();
    expect(parseWindowsProductUuid("not a uuid")).toBeNull();
    expect(normalizeUuid(` ${WINDOWS_UUID} `)).toBe(WINDOWS_UUID);
    expect(parseComputerName("\r\nFIN-LAPTOP-07\r\n")).toBe("FIN-LAPTOP-07");
    expect(parseComputerName("null\r\n")).toBeUndefined();
    expect(parseInstallFileTime("133700000000000000\r\n")).toBe("133700000000000000");
    expect(parseInstallFileTime("11/20/2025")).toBeUndefined();
  });
});

describe("Linux facts", () => {
  it("uses the product UUID when the firmware exposes one", async () => {
    const info = await getDeviceInfo({
      exec: fakeExec({}),
      platform: "linux",
      readFile: files({
        [LINUX_PRODUCT_UUID_PATH]: `${WINDOWS_UUID}\n`,
        [LINUX_MACHINE_ID_PATH]: "machine-id\n",
      }),
      hostname: () => "ubuntu-box",
      release: () => "6.8.0-45-generic",
      fresh: true,
    });

    expect(info).toEqual({
      name: "ubuntu-box",
      hostname: "ubuntu-box",
      platform: "linux",
      osVersion: "6.8.0-45-generic",
      hardwareUuid: WINDOWS_UUID,
    });
  });

  it("hashes the machine-id when the product UUID is missing", async () => {
    const info = await getDeviceInfo({
      exec: fakeExec({}),
      platform: "linux",
      readFile: files({ [LINUX_MACHINE_ID_PATH]: " 0123456789abcdef \n" }),
      hostname: () => "ubuntu-box",
      release: () => "6.8.0-45-generic",
      fresh: true,
    });

    expect(info.hardwareUuid).toBe(linuxMachineIdHash("0123456789abcdef"));
    expect(info.hardwareUuid).not.toContain("0123456789abcdef");
  });

  it("treats a placeholder product UUID as unreadable and hashes the machine-id", async () => {
    const info = await getDeviceInfo({
      exec: fakeExec({}),
      platform: "linux",
      readFile: files({
        [LINUX_PRODUCT_UUID_PATH]: "00000000-0000-0000-0000-000000000000\n",
        [LINUX_MACHINE_ID_PATH]: "machine-id\n",
      }),
      hostname: () => "ubuntu-box",
      release: () => "6.8.0-45-generic",
      fresh: true,
    });

    expect(info.hardwareUuid).toBe(linuxMachineIdHash("machine-id"));
  });

  it("leaves the identity null when neither file can be read", async () => {
    const info = await getDeviceInfo({
      exec: fakeExec({}),
      platform: "linux",
      readFile: files({}),
      hostname: () => "ubuntu-box",
      release: () => "6.8.0-45-generic",
      fresh: true,
    });

    expect(info.hardwareUuid).toBeNull();
  });
});

describe("getCurrentOSVersion", () => {
  it("uses os.release() on Windows and Linux", async () => {
    expect(await getCurrentOSVersion(fakeExec({}), "windows")).toBe(release());
    expect(await getCurrentOSVersion(fakeExec({}), "linux")).toBe(release());
  });

  it("uses sw_vers on macOS", async () => {
    const exec = fakeExec({
      "/usr/bin/sw_vers -productVersion": "15.1\n",
    });

    expect(await getCurrentOSVersion(exec, "macos")).toBe("15.1");
  });
});
