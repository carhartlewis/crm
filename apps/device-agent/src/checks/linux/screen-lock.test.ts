import { describe, expect, it } from "bun:test";
import { GNOME_SCREEN_LOCK_HINT } from "../../shared/constants.ts";
import type { CheckResult } from "../../shared/types.ts";
import type { ExecOutcome, ExecRunner } from "../exec.ts";
import type { CheckContext } from "../types.ts";
import {
  decideScreenLock,
  GSETTINGS_PATH,
  linuxScreenLock,
  MAX_IDLE_DELAY_SECONDS,
  MAX_LOCK_DELAY_SECONDS,
  parseScreenLock,
  SCREEN_LOCK_COMMAND,
  SCREEN_LOCK_TIMEOUT_MS,
  unmeasuredDesktopResult,
  unmeasuredProfileResult,
} from "./screen-lock.ts";

const OBSERVED_AT = "2026-11-27T09:30:00.000Z";

/** The three GNOME keys: lock-enabled, the session idle-delay and the screensaver lock-delay. */
const LOCK_ON = "true\n";

const LOCK_OFF = "false\n";

const DELAY_300 = "uint32 300\n";

const DELAY_600 = "uint32 600\n";

const DELAY_NEVER = "uint32 0\n";

/** GNOME's own default: the screen blanks, then locks a minute later. */
const LOCK_DELAY_60 = "uint32 60\n";

const LOCK_DELAY_HOUR = "uint32 3600\n";

/** A GNOME session's own profile file; the test binary is a file every host has. */
const DCONF_PROFILE_PATH = process.execPath;

/** A GNOME session, as the agent's own environment names it. */
const GNOME_SESSION = {
  XDG_CURRENT_DESKTOP: "ubuntu:GNOME",
  DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
  XDG_RUNTIME_DIR: "/run/user/1000",
  XDG_CONFIG_HOME: "/home/ada/.config-gnome",
  DCONF_PROFILE: DCONF_PROFILE_PATH,
};

function succeeded(stdout: string, exitCode = 0, stderr = ""): ExecOutcome {
  return {
    stdout,
    stderr,
    exitCode,
    durationMs: 31,
    error: exitCode === 0 ? undefined : "failed",
  };
}

function contextFor(exec: ExecRunner, env: CheckContext["env"] = GNOME_SESSION): CheckContext {
  return {
    exec,
    now: () => new Date(OBSERVED_AT),
    signal: new AbortController().signal,
    platform: "linux",
    env,
  };
}

function linuxScreenLockRun(
  exec: ExecRunner,
  env: CheckContext["env"] = GNOME_SESSION,
): Promise<CheckResult> {
  return linuxScreenLock.run(contextFor(exec, env));
}

describe("parseScreenLock", () => {
  it("reports pass when the screen locks and both delays are short", () => {
    const result = parseScreenLock(
      [succeeded(LOCK_ON), succeeded(DELAY_300), succeeded(LOCK_DELAY_60)],
      OBSERVED_AT,
    );

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
    expect(result.evidence.command).toBe(SCREEN_LOCK_COMMAND);
    expect(result.evidence.exitCode).toBe(0);
    expect(JSON.parse(result.evidence.stdout)).toEqual({
      desktop: "gnome",
      lockEnabled: true,
      idleDelaySeconds: 300,
      lockDelaySeconds: 60,
    });
  });

  it("reports fail when the lock is off", () => {
    const result = parseScreenLock(
      [succeeded(LOCK_OFF), succeeded(DELAY_300), succeeded(LOCK_DELAY_60)],
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reports fail when a readable delay is above 300 s", () => {
    const result = parseScreenLock(
      [succeeded(LOCK_ON), succeeded(DELAY_600), succeeded(LOCK_DELAY_60)],
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reports fail when GNOME waits more than 60 s after blanking", () => {
    const result = parseScreenLock(
      [succeeded(LOCK_ON), succeeded(DELAY_300), succeeded(LOCK_DELAY_HOUR)],
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reports unknown, not pass, when the delay is 0, which means never", () => {
    const result = parseScreenLock(
      [succeeded(LOCK_ON), succeeded(DELAY_NEVER), succeeded(LOCK_DELAY_60)],
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
  });

  it("reports unknown, not pass, when the lock delay could not be read", () => {
    const result = parseScreenLock(
      [
        succeeded(LOCK_ON),
        succeeded(DELAY_300),
        succeeded("", 1, "No such key for the screensaver\n"),
      ],
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
    expect(JSON.parse(result.evidence.stdout).lockDelaySeconds).toBeNull();
  });

  it("reports unknown when gsettings answers with a schema error", () => {
    const result = parseScreenLock(
      [
        succeeded("", 1, "No such schema “org.gnome.desktop.screensaver”\n"),
        succeeded(DELAY_300),
        succeeded(LOCK_DELAY_60),
      ],
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
  });

  it("reports unknown, with no exit code, when the session bus is unreachable", () => {
    const result = parseScreenLock(
      [
        {
          stdout: "",
          stderr: "Cannot autolaunch D-Bus without X11 $DISPLAY\n",
          exitCode: 1,
          error: "failed",
          durationMs: 12,
        },
        succeeded(DELAY_300),
        succeeded(LOCK_DELAY_60),
      ],
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
    expect(result.evidence.exitCode).toBe(0);
  });

  it("reports unknown when gsettings is not installed", () => {
    const result = parseScreenLock(
      [
        {
          stdout: "",
          stderr: "",
          exitCode: null,
          error: "not_found",
          durationMs: 0,
        },
        {
          stdout: "",
          stderr: "",
          exitCode: null,
          error: "not_found",
          durationMs: 0,
        },
        {
          stdout: "",
          stderr: "",
          exitCode: null,
          error: "not_found",
          durationMs: 0,
        },
      ],
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("command_failed");
    expect(result.evidence.exitCode).toBeNull();
  });
});

describe("decideScreenLock", () => {
  it("accepts exactly the two limits", () => {
    expect(
      decideScreenLock({
        lockEnabled: true,
        idleDelaySeconds: MAX_IDLE_DELAY_SECONDS,
        lockDelaySeconds: MAX_LOCK_DELAY_SECONDS,
      }),
    ).toEqual({ status: "pass", reason: "enabled" });
  });

  it("does not pass a session that never blanks", () => {
    expect(
      decideScreenLock({
        lockEnabled: true,
        idleDelaySeconds: 0,
        lockDelaySeconds: 60,
      }),
    ).toEqual({ status: "unknown", reason: "empty_output" });
  });

  it("fails a lock that is off even with a short delay", () => {
    expect(
      decideScreenLock({
        lockEnabled: false,
        idleDelaySeconds: 60,
        lockDelaySeconds: 60,
      }),
    ).toEqual({ status: "fail", reason: "disabled" });
  });

  it("stays unknown when the lock flag could not be read", () => {
    expect(
      decideScreenLock({
        lockEnabled: null,
        idleDelaySeconds: 300,
        lockDelaySeconds: 60,
      }),
    ).toEqual({ status: "unknown", reason: "empty_output" });
  });

  it("fails a lock delay one second past the limit", () => {
    expect(
      decideScreenLock({
        lockEnabled: true,
        idleDelaySeconds: 300,
        lockDelaySeconds: MAX_LOCK_DELAY_SECONDS + 1,
      }),
    ).toEqual({ status: "fail", reason: "disabled" });
  });

  it("stays unknown, never pass, when the lock delay could not be read", () => {
    expect(
      decideScreenLock({
        lockEnabled: true,
        idleDelaySeconds: 300,
        lockDelaySeconds: null,
      }),
    ).toEqual({ status: "unknown", reason: "empty_output" });
  });
});

describe("unmeasuredProfileResult", () => {
  it("records the profile it could not read", () => {
    const result = unmeasuredProfileResult("comp-managed", OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
    expect(result.evidence.exitCode).toBeNull();
    expect(JSON.parse(result.evidence.stdout)).toEqual({
      desktop: "gnome",
      dconfProfile: "comp-managed",
    });
    expect(result.evidence.stderr).toContain("comp-managed");
  });
});

describe("unmeasuredDesktopResult", () => {
  it("records the desktop and why nothing was measured", () => {
    const result = unmeasuredDesktopResult("kde", "XDG_CURRENT_DESKTOP=KDE", OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
    expect(result.evidence.exitCode).toBeNull();
    expect(JSON.parse(result.evidence.stdout)).toEqual({ desktop: "kde" });
    expect(result.evidence.stderr).toBe("the session is not GNOME: XDG_CURRENT_DESKTOP=KDE");
  });

  it("records an undetermined desktop as null", () => {
    const result = unmeasuredDesktopResult(null, null, OBSERVED_AT);

    expect(JSON.parse(result.evidence.stdout)).toEqual({ desktop: null });
    expect(result.evidence.stderr).toBe("the session is not GNOME");
  });
});

describe("linuxScreenLock.run", () => {
  it("reads the three GNOME keys with the session bus forwarded", async () => {
    const calls: Array<{
      command: string;
      args: readonly string[];
      env?: Readonly<Record<string, string>>;
      timeoutMs: number;
    }> = [];

    const exec: ExecRunner = async (command, args, options) => {
      calls.push({
        command,
        args,
        env: options.env,
        timeoutMs: options.timeoutMs,
      });

      if (args[2] === "lock-enabled") return succeeded(LOCK_ON);

      if (args[2] === "lock-delay") return succeeded(LOCK_DELAY_60);

      return succeeded(DELAY_300);
    };

    const result = await linuxScreenLockRun(exec);

    expect(calls).toEqual([
      {
        command: GSETTINGS_PATH,
        args: ["get", "org.gnome.desktop.screensaver", "lock-enabled"],
        env: {
          DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
          XDG_RUNTIME_DIR: "/run/user/1000",
          XDG_CONFIG_HOME: "/home/ada/.config-gnome",
          DCONF_PROFILE: DCONF_PROFILE_PATH,
        },
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
      },
      {
        command: GSETTINGS_PATH,
        args: ["get", "org.gnome.desktop.session", "idle-delay"],
        env: {
          DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
          XDG_RUNTIME_DIR: "/run/user/1000",
          XDG_CONFIG_HOME: "/home/ada/.config-gnome",
          DCONF_PROFILE: DCONF_PROFILE_PATH,
        },
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
      },
      {
        command: GSETTINGS_PATH,
        args: ["get", "org.gnome.desktop.screensaver", "lock-delay"],
        env: {
          DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
          XDG_RUNTIME_DIR: "/run/user/1000",
          XDG_CONFIG_HOME: "/home/ada/.config-gnome",
          DCONF_PROFILE: DCONF_PROFILE_PATH,
        },
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
      },
    ]);
    expect(result.status).toBe("pass");
  });

  it("forwards only the session variables it was given", async () => {
    const envs: Array<Readonly<Record<string, string>> | undefined> = [];

    await linuxScreenLockRun(
      async (command, args, options) => {
        envs.push(options.env);

        if (args[2] === "lock-enabled") return succeeded(LOCK_ON);

        if (args[2] === "lock-delay") return succeeded(LOCK_DELAY_60);

        return succeeded(DELAY_300);
      },
      { XDG_CURRENT_DESKTOP: "GNOME" },
    );

    expect(envs).toEqual([{}, {}, {}]);
  });

  it("stays unknown when the selected dconf profile cannot be read", async () => {
    const commands: string[] = [];

    const result = await linuxScreenLockRun(
      async (command) => {
        commands.push(command);

        return succeeded(LOCK_ON);
      },
      {
        XDG_CURRENT_DESKTOP: "GNOME",
        DCONF_PROFILE: "comp-profile-that-does-not-exist",
      },
    );

    expect(commands).toEqual([]);
    expect(result.status).toBe("unknown");
    expect(result.evidence.stderr).toContain("dconf profile");
  });

  it("does not read GNOME keys on a KDE session", async () => {
    const commands: string[] = [];

    const result = await linuxScreenLockRun(
      async (command) => {
        commands.push(command);

        return succeeded(LOCK_ON);
      },
      { XDG_CURRENT_DESKTOP: "KDE" },
    );

    expect(commands).toEqual([]);
    expect(result.status).toBe("unknown");
    expect(result.evidence.stderr).toBe("the session is not GNOME: XDG_CURRENT_DESKTOP=KDE");
  });

  it("reports unknown for a desktop the reader does not know", async () => {
    const result = await linuxScreenLockRun(async () => succeeded(LOCK_ON), {
      XDG_CURRENT_DESKTOP: "sway",
    });

    expect(result.status).toBe("unknown");
    expect(JSON.parse(result.evidence.stdout)).toEqual({ desktop: null });
  });
});

describe("linuxScreenLock copy", () => {
  it("offers the GNOME screen-lock hint, which main accepts on Linux", () => {
    expect(linuxScreenLock.fix?.settingsUrls).toEqual([GNOME_SCREEN_LOCK_HINT]);
  });

  it("shows On, Off and Unknown in the window's column", () => {
    expect(columnValue(LOCK_ON, DELAY_300, LOCK_DELAY_60)).toBe("On");
    expect(columnValue(LOCK_OFF, DELAY_300, LOCK_DELAY_60)).toBe("Off");
    expect(columnValue("", "", "")).toBe("Unknown");
  });
});

/** The window's right-hand column for one reading. */
function columnValue(stdout: string, delay: string, lockDelay: string) {
  return linuxScreenLock.value(
    parseScreenLock([succeeded(stdout), succeeded(delay), succeeded(lockDelay)], OBSERVED_AT),
  );
}
