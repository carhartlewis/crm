import { afterEach, describe, expect, it } from "bun:test";
import type { ExecOutcome, ExecRunner } from "../exec.ts";
import type { CheckContext } from "../types.ts";
import { windowsAntivirus } from "./antivirus.ts";
import { windowsDiskEncryption } from "./disk-encryption.ts";
import { windowsFirewall } from "./firewall.ts";
import { netPath, windowsPasswordPolicy } from "./password-policy.ts";
import { powershellPath } from "./powershell.ts";
import { regPath, windowsScreenLock } from "./screen-lock.ts";

/**
 * The Windows checks must start the tools Windows actually installed.
 *
 * A Windows install can live on another drive, and then every tool lives under `D:\Windows`
 * instead. The checks resolve their paths when they run, from `SystemRoot`, so this sets that
 * variable the way the agent's own environment carries it.
 */

const ORIGINAL_ROOT = process.env.SystemRoot;

afterEach(() => {
  if (ORIGINAL_ROOT === undefined) delete process.env.SystemRoot;
  else process.env.SystemRoot = ORIGINAL_ROOT;
});

const OBSERVED_AT = "2026-11-27T09:30:00.000Z";

const POWERSHELL_ON_D = "D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

const NET_ON_D = "D:\\Windows\\System32\\net.exe";

const REG_ON_D = "D:\\Windows\\System32\\reg.exe";

/** `Get-NetFirewallProfile -PolicyStore ActiveStore | … | ConvertTo-Json` with every profile on. */
const EVERY_PROFILE_ON = `[
    {
        "Name":  "Domain",
        "Enabled":  true
    },
    {
        "Name":  "Private",
        "Enabled":  true
    },
    {
        "Name":  "Public",
        "Enabled":  true
    }
]`;

/** `net accounts` with a minimum length under the check's floor. */
const PASSWORD_FOUR = "Minimum password length:                           4\r\n";

function succeeded(stdout: string): ExecOutcome {
  return { stdout, stderr: "", exitCode: 0, durationMs: 12 };
}

function notFound(): ExecOutcome {
  return {
    stdout: "",
    stderr: "",
    exitCode: null,
    error: "not_found",
    durationMs: 0,
  };
}

function contextFor(exec: ExecRunner): CheckContext {
  return {
    exec,
    now: () => new Date(OBSERVED_AT),
    signal: new AbortController().signal,
    platform: "windows",
    env: {},
  };
}

describe("the Windows checks with SystemRoot on another drive", () => {
  it("resolves every tool from that root", () => {
    process.env.SystemRoot = "D:\\Windows";

    expect(powershellPath()).toBe(POWERSHELL_ON_D);
    expect(netPath()).toBe(NET_ON_D);
    expect(regPath()).toBe(REG_ON_D);
  });

  it("starts every check's tool from that root, and reports unknown when it is missing", async () => {
    process.env.SystemRoot = "D:\\Windows";

    const commands: string[] = [];

    const exec: ExecRunner = async (command) => {
      commands.push(command);

      return notFound();
    };

    const results = await Promise.all([
      windowsDiskEncryption.run(contextFor(exec)),
      windowsAntivirus.run(contextFor(exec)),
      windowsFirewall.run(contextFor(exec)),
      windowsPasswordPolicy.run(contextFor(exec)),
      windowsScreenLock.run(contextFor(exec)),
    ]);

    expect(new Set(commands)).toEqual(new Set([POWERSHELL_ON_D, NET_ON_D, REG_ON_D]));
    expect(results.map((result) => result.status)).toEqual([
      "unknown",
      "unknown",
      "unknown",
      "unknown",
      "unknown",
    ]);
  });

  it("passes through that PowerShell and keeps the evidence command", async () => {
    process.env.SystemRoot = "D:\\Windows";

    const commands: string[] = [];

    const exec: ExecRunner = async (command) => {
      commands.push(command);

      return succeeded(EVERY_PROFILE_ON);
    };

    const result = await windowsFirewall.run(contextFor(exec));

    expect(commands).toEqual([POWERSHELL_ON_D]);
    expect(result.status).toBe("pass");
    expect(result.evidence.command).toBe(
      "powershell Get-NetFirewallProfile -PolicyStore ActiveStore",
    );
  });

  it("fails through net.exe from that root", async () => {
    process.env.SystemRoot = "D:\\Windows";

    const commands: string[] = [];

    const exec: ExecRunner = async (command) => {
      commands.push(command);

      return succeeded(PASSWORD_FOUR);
    };

    const result = await windowsPasswordPolicy.run(contextFor(exec));

    expect(commands).toEqual([NET_ON_D]);
    expect(result.status).toBe("fail");
    expect(result.evidence.command).toBe("net accounts");
  });

  it("falls back to C:\\Windows when SystemRoot is not a drive path", () => {
    process.env.SystemRoot = "Windows";

    expect(powershellPath()).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  });
});
