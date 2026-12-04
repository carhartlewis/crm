import { describe, expect, it } from "bun:test";
import type { ExecOutcome, ExecRunner } from "../exec.ts";
import type { CheckContext } from "../types.ts";
import {
  decideScreenLock,
  DESKTOP_KEY,
  DESKTOP_POLICY_KEY,
  MAX_LOCK_TIMEOUT_SECONDS,
  parseScreenLock,
  POLICY_KEY,
  POLICY_TIMEOUT_VALUE,
  readScreenSaverExecutable,
  regPath,
  SCREEN_LOCK_COMMAND,
  SCREEN_LOCK_TIMEOUT_MS,
  SCREENSAVER_ACTIVE_VALUE,
  SCREENSAVER_EXECUTABLE_VALUE,
  SCREENSAVER_SECURE_VALUE,
  SCREENSAVER_TIMEOUT_VALUE,
  type ScreenLockReads,
  type ScreenSaverProgram,
  UNVERIFIED_SCREEN_SAVER,
  windowsScreenLock,
} from "./screen-lock.ts";

const OBSERVED_AT = "2026-11-27T09:30:00.000Z";

/** `reg query … /v InactivityTimeoutSecs` on a machine with the security policy set to 300 s. */
const POLICY_300 = `HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System
    InactivityTimeoutSecs    REG_DWORD    0x12c

`;

/** The same policy at 600 s, printed in hex as `reg query` prints a DWORD. */
const POLICY_600 = `HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Policies\\System
    InactivityTimeoutSecs    REG_DWORD    0x258

`;

/** A machine with no machine policy, which is the usual case outside a managed fleet. */
const VALUE_NOT_SET = "";

const VALUE_NOT_SET_STDERR =
  "ERROR: The system was unable to find the specified registry key or value.\r\n";

const SCREENSAVER_600 = `HKEY_CURRENT_USER\\Control Panel\\Desktop
    ScreenSaveTimeOut    REG_SZ    600

`;

const SCREENSAVER_300 = `HKEY_CURRENT_USER\\Control Panel\\Desktop
    ScreenSaveTimeOut    REG_SZ    300

`;

const SECURE_ON = `HKEY_CURRENT_USER\\Control Panel\\Desktop
    ScreenSaverIsSecure    REG_SZ    1

`;

const SECURE_OFF = `HKEY_CURRENT_USER\\Control Panel\\Desktop
    ScreenSaverIsSecure    REG_SZ    0

`;

/** The screensaver runs, so its timeout and its password prompt decide the lock. */
const ACTIVE_ON = `HKEY_CURRENT_USER\\Control Panel\\Desktop
    ScreenSaveActive    REG_SZ    1

`;

/** The person turned the screensaver off: a short timeout on it locks nothing. */
const ACTIVE_OFF = `HKEY_CURRENT_USER\\Control Panel\\Desktop
    ScreenSaveActive    REG_SZ    0

`;

/** The screensaver program Windows launches when the idle timeout expires. */
const SCREENSAVER_EXECUTABLE = `HKEY_CURRENT_USER\\Control Panel\\Desktop
    SCRNSAVE.EXE    REG_SZ    C:\\Windows\\system32\\Bubbles.scr

`;

/** A program path that exists on the machine running the spec. */
const EXISTING_PROGRAM = `HKEY_CURRENT_USER\\Control Panel\\Desktop
    SCRNSAVE.EXE    REG_SZ    ${process.execPath}

`;

/** A screensaver Windows can launch. */
const RUNS: ScreenSaverProgram = {
  executable: "C:\\Windows\\system32\\Bubbles.scr",
  exists: true,
};

/** A configured program that is not a file on the PC, so the screensaver never starts. */
const MISSING: ScreenSaverProgram = {
  executable: "C:\\missing\\gone.scr",
  exists: false,
};

function read(stdout: string, stderr = "", exitCode = 0): ExecOutcome {
  return { stdout, stderr, exitCode, durationMs: 24 };
}

function missingValue(): ExecOutcome {
  return {
    stdout: VALUE_NOT_SET,
    stderr: VALUE_NOT_SET_STDERR,
    exitCode: 1,
    error: "failed",
    durationMs: 21,
  };
}

function denied(): ExecOutcome {
  return {
    stdout: "",
    stderr: "ERROR: Access is denied.\r\n",
    exitCode: 1,
    error: "failed",
    durationMs: 20,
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

type Reads = ScreenLockReads;

/** A machine with no machine limit and no Group Policy, locked only by the user's screensaver. */
function userScreensaver(timeout: ExecOutcome, secure: ExecOutcome, active: ExecOutcome): Reads {
  return [missingValue(), missingValue(), missingValue(), missingValue(), timeout, secure, active];
}

/** A managed machine whose Group Policy sets the three screensaver values. */
function policyScreensaver(timeout: ExecOutcome, secure: ExecOutcome, active: ExecOutcome): Reads {
  return [missingValue(), timeout, secure, active, missingValue(), missingValue(), missingValue()];
}

describe("parseScreenLock", () => {
  it("reports pass when the machine policy locks within 300 s", () => {
    const result = parseScreenLock(
      [
        read(POLICY_300),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
      ],
      OBSERVED_AT,
    );

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
    expect(result.evidence.command).toBe(SCREEN_LOCK_COMMAND);
    expect(result.evidence.exitCode).toBe(0);
    expect(JSON.parse(result.evidence.stdout)).toEqual({
      InactivityTimeoutSecs: 300,
      ScreenSaveTimeOut: null,
      ScreenSaverIsSecure: null,
      ScreenSaveActive: null,
      ScreenSaver: UNVERIFIED_SCREEN_SAVER,
      Policy: {
        ScreenSaveTimeOut: null,
        ScreenSaverIsSecure: null,
        ScreenSaveActive: null,
      },
    });
  });

  it("reports fail when the machine policy locks after more than 300 s", () => {
    const result = parseScreenLock(
      [
        read(POLICY_600),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
      ],
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
    expect(JSON.parse(result.evidence.stdout).InactivityTimeoutSecs).toBe(600);
  });

  it("reports pass when the user's screensaver is short and locks on resume", () => {
    const result = parseScreenLock(
      userScreensaver(read(SCREENSAVER_300), read(SECURE_ON), read(ACTIVE_ON)),
      OBSERVED_AT,
      RUNS,
    );

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
  });

  it("reports unknown, not pass, when the configured program is missing", () => {
    const result = parseScreenLock(
      userScreensaver(read(SCREENSAVER_300), read(SECURE_ON), read(ACTIVE_ON)),
      OBSERVED_AT,
      MISSING,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
    expect(JSON.parse(result.evidence.stdout).ScreenSaver).toEqual(MISSING);
  });

  it("reports unknown when no program is named, never a pass", () => {
    const result = parseScreenLock(
      userScreensaver(read(SCREENSAVER_300), read(SECURE_ON), read(ACTIVE_ON)),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(JSON.parse(result.evidence.stdout).ScreenSaver).toEqual(UNVERIFIED_SCREEN_SAVER);
  });

  it("reports fail when a readable screensaver timeout is above 300 s", () => {
    const result = parseScreenLock(
      userScreensaver(read(SCREENSAVER_600), read(SECURE_ON), read(ACTIVE_ON)),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reports fail when the screensaver does not lock on resume", () => {
    const result = parseScreenLock(
      userScreensaver(read(SCREENSAVER_300), read(SECURE_OFF), read(ACTIVE_ON)),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reports fail when the screensaver is off, which never locks", () => {
    const result = parseScreenLock(
      userScreensaver(read(SCREENSAVER_300), read(SECURE_ON), read(ACTIVE_OFF)),
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
    expect(JSON.parse(result.evidence.stdout).ScreenSaveActive).toBe(0);
  });

  it("reports unknown, not pass, when no timeout is configured", () => {
    const result = parseScreenLock(
      userScreensaver(missingValue(), missingValue(), missingValue()),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
    expect(JSON.parse(result.evidence.stdout)).toEqual({
      InactivityTimeoutSecs: null,
      ScreenSaveTimeOut: null,
      ScreenSaverIsSecure: null,
      ScreenSaveActive: null,
      ScreenSaver: UNVERIFIED_SCREEN_SAVER,
      Policy: {
        ScreenSaveTimeOut: null,
        ScreenSaverIsSecure: null,
        ScreenSaveActive: null,
      },
    });
  });

  it("prefers the policy screensaver values over the user's own", () => {
    const result = parseScreenLock(
      [
        missingValue(),
        read(SCREENSAVER_300),
        read(SECURE_ON),
        read(ACTIVE_ON),
        read(SCREENSAVER_600),
        read(SECURE_OFF),
        read(ACTIVE_OFF),
      ],
      OBSERVED_AT,
      RUNS,
    );

    expect(result.status).toBe("pass");
    const evidence = JSON.parse(result.evidence.stdout);

    expect(evidence.ScreenSaveTimeOut).toBe(600);
    expect(evidence.ScreenSaverIsSecure).toBe(0);
    expect(evidence.Policy.ScreenSaveTimeOut).toBe(300);
    expect(evidence.Policy.ScreenSaverIsSecure).toBe(1);
  });

  it("fails a policy timeout above 300 s even when the user's key is short", () => {
    const result = parseScreenLock(
      [
        missingValue(),
        read(SCREENSAVER_600),
        read(SECURE_ON),
        read(ACTIVE_ON),
        read(SCREENSAVER_300),
        read(SECURE_ON),
        read(ACTIVE_ON),
      ],
      OBSERVED_AT,
    );

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
  });

  it("reports pass when only the policy key is readable", () => {
    const result = parseScreenLock(
      policyScreensaver(read(SCREENSAVER_300), read(SECURE_ON), read(ACTIVE_ON)),
      OBSERVED_AT,
      RUNS,
    );

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
  });

  it("reports unknown when the timeout applies but the secure flag is absent", () => {
    const result = parseScreenLock(
      userScreensaver(read(SCREENSAVER_300), missingValue(), read(ACTIVE_ON)),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
  });

  it("reports unknown and no exit code when one read never started", () => {
    const result = parseScreenLock(
      [
        read(POLICY_300),
        missingValue(),
        missingValue(),
        missingValue(),
        {
          stdout: "",
          stderr: "",
          exitCode: null,
          error: "timed_out",
          durationMs: 10_000,
        },
        missingValue(),
        missingValue(),
      ],
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("timed_out");
    expect(result.evidence.exitCode).toBeNull();
  });

  it("reports unknown with the matching reason when a read is denied", () => {
    const result = parseScreenLock(
      [
        read(POLICY_300),
        missingValue(),
        missingValue(),
        missingValue(),
        denied(),
        missingValue(),
        missingValue(),
      ],
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
  });

  it("reports unknown when neither screensaver key can be read", () => {
    const result = parseScreenLock(
      [missingValue(), denied(), denied(), denied(), denied(), denied(), denied()],
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
  });

  it("reports unknown for an output it cannot decode", () => {
    const result = parseScreenLock(
      [
        read("InactivityTimeoutSecs    REG_SZ    not-a-number\n"),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
      ],
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
  });
});

describe("decideScreenLock", () => {
  it("lets a non-zero machine policy decide alone", () => {
    expect(
      decideScreenLock({
        policyTimeoutSeconds: 300,
        policyScreensaverTimeoutSeconds: null,
        policyScreenSaverIsSecure: null,
        policyScreenSaverActive: null,
        screensaverTimeoutSeconds: 3600,
        screenSaverIsSecure: 0,
        screenSaverActive: 0,
      }),
    ).toEqual({ status: "pass", reason: "enabled" });
  });

  it("ignores a zero machine policy, which means no limit", () => {
    expect(
      decideScreenLock({
        policyTimeoutSeconds: 0,
        policyScreensaverTimeoutSeconds: null,
        policyScreenSaverIsSecure: null,
        policyScreenSaverActive: null,
        screensaverTimeoutSeconds: 0,
        screenSaverIsSecure: null,
        screenSaverActive: null,
      }),
    ).toEqual({ status: "unknown", reason: "empty_output" });
  });

  it("treats a zero screensaver timeout as no lock configured", () => {
    expect(
      decideScreenLock({
        policyTimeoutSeconds: null,
        policyScreensaverTimeoutSeconds: null,
        policyScreenSaverIsSecure: null,
        policyScreenSaverActive: null,
        screensaverTimeoutSeconds: 0,
        screenSaverIsSecure: 1,
        screenSaverActive: 1,
      }),
    ).toEqual({ status: "unknown", reason: "empty_output" });
  });

  it("fails a screensaver that is off, which never locks", () => {
    expect(
      decideScreenLock({
        policyTimeoutSeconds: null,
        policyScreensaverTimeoutSeconds: null,
        policyScreenSaverIsSecure: null,
        policyScreenSaverActive: null,
        screensaverTimeoutSeconds: 300,
        screenSaverIsSecure: 1,
        screenSaverActive: 0,
      }),
    ).toEqual({ status: "fail", reason: "disabled" });
  });

  it("accepts exactly the limit", () => {
    expect(
      decideScreenLock(
        {
          policyTimeoutSeconds: null,
          policyScreensaverTimeoutSeconds: null,
          policyScreenSaverIsSecure: null,
          policyScreenSaverActive: null,
          screensaverTimeoutSeconds: MAX_LOCK_TIMEOUT_SECONDS,
          screenSaverIsSecure: 1,
          screenSaverActive: 1,
        },
        RUNS,
      ),
    ).toEqual({ status: "pass", reason: "enabled" });
  });

  it("never passes on a screensaver program that is not a file", () => {
    expect(
      decideScreenLock(
        {
          policyTimeoutSeconds: null,
          policyScreensaverTimeoutSeconds: null,
          policyScreenSaverIsSecure: null,
          policyScreenSaverActive: null,
          screensaverTimeoutSeconds: MAX_LOCK_TIMEOUT_SECONDS,
          screenSaverIsSecure: 1,
          screenSaverActive: 1,
        },
        MISSING,
      ),
    ).toEqual({ status: "unknown", reason: "empty_output" });
  });

  it("uses a policy screensaver value in place of the user's own", () => {
    expect(
      decideScreenLock(
        {
          policyTimeoutSeconds: null,
          policyScreensaverTimeoutSeconds: 300,
          policyScreenSaverIsSecure: 1,
          policyScreenSaverActive: 1,
          screensaverTimeoutSeconds: 600,
          screenSaverIsSecure: 0,
          screenSaverActive: 0,
        },
        RUNS,
      ),
    ).toEqual({ status: "pass", reason: "enabled" });
  });

  it("fails a policy that opens the session longer than the user's own setting", () => {
    expect(
      decideScreenLock({
        policyTimeoutSeconds: null,
        policyScreensaverTimeoutSeconds: 600,
        policyScreenSaverIsSecure: 1,
        policyScreenSaverActive: 1,
        screensaverTimeoutSeconds: 300,
        screenSaverIsSecure: 1,
        screenSaverActive: 1,
      }),
    ).toEqual({ status: "fail", reason: "disabled" });
  });
});

describe("windowsScreenLock.run", () => {
  it("reads the nine registry values with the fixed reg.exe", async () => {
    const calls: Array<{
      command: string;
      args: readonly string[];
      timeoutMs: number;
    }> = [];

    const exec: ExecRunner = async (command, args, options) => {
      calls.push({ command, args, timeoutMs: options.timeoutMs });

      return missingValue();
    };

    await windowsScreenLock.run(contextFor(exec));

    expect(calls).toEqual([
      {
        command: regPath(),
        args: ["query", POLICY_KEY, "/v", POLICY_TIMEOUT_VALUE],
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
      },
      {
        command: regPath(),
        args: ["query", DESKTOP_POLICY_KEY, "/v", SCREENSAVER_TIMEOUT_VALUE],
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
      },
      {
        command: regPath(),
        args: ["query", DESKTOP_POLICY_KEY, "/v", SCREENSAVER_SECURE_VALUE],
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
      },
      {
        command: regPath(),
        args: ["query", DESKTOP_POLICY_KEY, "/v", SCREENSAVER_ACTIVE_VALUE],
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
      },
      {
        command: regPath(),
        args: ["query", DESKTOP_KEY, "/v", SCREENSAVER_TIMEOUT_VALUE],
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
      },
      {
        command: regPath(),
        args: ["query", DESKTOP_KEY, "/v", SCREENSAVER_SECURE_VALUE],
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
      },
      {
        command: regPath(),
        args: ["query", DESKTOP_KEY, "/v", SCREENSAVER_ACTIVE_VALUE],
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
      },
      {
        command: regPath(),
        args: ["query", DESKTOP_POLICY_KEY, "/v", SCREENSAVER_EXECUTABLE_VALUE],
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
      },
      {
        command: regPath(),
        args: ["query", DESKTOP_KEY, "/v", SCREENSAVER_EXECUTABLE_VALUE],
        timeoutMs: SCREEN_LOCK_TIMEOUT_MS,
      },
    ]);
  });

  it("passes when the screensaver program is a file on the PC", async () => {
    const result = await windowsScreenLock.run(contextFor(userMachine(read(EXISTING_PROGRAM))));

    expect(result.status).toBe("pass");
    expect(JSON.parse(result.evidence.stdout).ScreenSaver.exists).toBe(true);
  });

  it("reports unknown, not pass, when the program points at no file", async () => {
    const result = await windowsScreenLock.run(
      contextFor(userMachine(read(SCREENSAVER_EXECUTABLE))),
    );

    expect(result.status).toBe("unknown");
    expect(JSON.parse(result.evidence.stdout).ScreenSaver.exists).toBe(false);
  });

  it("prefers the Group Policy program over the user's own", async () => {
    const result = await windowsScreenLock.run(contextFor(groupPolicyMachine));

    expect(result.status).toBe("pass");
    expect(JSON.parse(result.evidence.stdout).ScreenSaver.executable).toBe(process.execPath);
  });
});

describe("readScreenSaverExecutable", () => {
  it("takes the policy value when it sets one, and the user's otherwise", () => {
    expect(readScreenSaverExecutable(read(EXISTING_PROGRAM), missingValue())).toBe(
      process.execPath,
    );
    expect(readScreenSaverExecutable(missingValue(), read(SCREENSAVER_EXECUTABLE))).toBe(
      "C:\\Windows\\system32\\Bubbles.scr",
    );
    expect(readScreenSaverExecutable(missingValue(), missingValue())).toBeNull();
  });

  it("reads a REG_SZ path with spaces and without its quotes", () => {
    const quoted = `HKEY_CURRENT_USER\\Control Panel\\Desktop
    SCRNSAVE.EXE    REG_SZ    "C:\\Program Files\\Saver\\my.scr"

`;

    expect(readScreenSaverExecutable(read(quoted), missingValue())).toBe(
      "C:\\Program Files\\Saver\\my.scr",
    );
  });
});

describe("windowsScreenLock copy", () => {
  it("offers the lock screen and sign-in pages for the fix", () => {
    expect(windowsScreenLock.fix?.settingsUrls).toEqual([
      "ms-settings:lockscreen",
      "ms-settings:signinoptions",
    ]);
  });

  it("shows On, Off and Unknown in the window's column", () => {
    expect(
      columnValue([
        read(POLICY_300),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
      ]),
    ).toBe("On");
    expect(
      columnValue([
        read(POLICY_600),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
        missingValue(),
      ]),
    ).toBe("Off");
    expect(
      columnValue(userScreensaver(read(SCREENSAVER_300), read(SECURE_ON), missingValue())),
    ).toBe("Unknown");
  });
});

/** The window's right-hand column for one reading. */
function columnValue(outcomes: Reads) {
  return windowsScreenLock.value(parseScreenLock(outcomes, OBSERVED_AT));
}

/** The registry of a machine whose user screensaver passes and whose program is `program`. */
function userMachine(program: ExecOutcome): ExecRunner {
  return async (command, args) => {
    const key = args[1];
    const value = args[3];

    if (key === POLICY_KEY) return missingValue();

    if (key === DESKTOP_POLICY_KEY) return missingValue();

    if (value === SCREENSAVER_TIMEOUT_VALUE) return read(SCREENSAVER_300);

    if (value === SCREENSAVER_SECURE_VALUE) return read(SECURE_ON);

    if (value === SCREENSAVER_ACTIVE_VALUE) return read(ACTIVE_ON);

    return program;
  };
}

/** A machine whose Group Policy names a program that exists and whose user names another. */
const groupPolicyMachine: ExecRunner = async (command, args) => {
  const key = args[1];
  const value = args[3];

  if (key === POLICY_KEY) return missingValue();

  if (key === DESKTOP_POLICY_KEY) {
    return value === SCREENSAVER_EXECUTABLE_VALUE ? read(EXISTING_PROGRAM) : missingValue();
  }

  if (value === SCREENSAVER_TIMEOUT_VALUE) return read(SCREENSAVER_300);

  if (value === SCREENSAVER_SECURE_VALUE) return read(SECURE_ON);

  if (value === SCREENSAVER_ACTIVE_VALUE) return read(ACTIVE_ON);

  return read(SCREENSAVER_EXECUTABLE);
};
