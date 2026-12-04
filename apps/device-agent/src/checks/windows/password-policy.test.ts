import { describe, expect, it } from "bun:test";
import type { ExecOutcome, ExecRunner } from "../exec.ts";
import type { CheckContext } from "../types.ts";
import {
  MINIMUM_PASSWORD_LENGTH,
  netPath,
  PASSWORD_POLICY_COMMAND,
  PASSWORD_POLICY_TIMEOUT_MS,
  parsePasswordPolicy,
  windowsPasswordPolicy,
} from "./password-policy.ts";

const OBSERVED_AT = "2026-11-27T09:30:00.000Z";

/** What `net accounts` prints on a Windows 11 workstation, with a minimum of eight characters. */
const POLICY_EIGHT = `Force user logoff how long after time expires?:       Never
Minimum password age (days):                          0
Maximum password age (days):                          42
Minimum password length:                              8
Length of password history maintained:                None
Lockout threshold:                                    Never
Lockout duration (minutes):                           Not applicable
Lockout observation window (minutes):                 Not applicable
Computer role:                                        WORKSTATION
The command completed successfully.

`;

const POLICY_FOUR = POLICY_EIGHT.replace(
  "Minimum password length:                              8",
  "Minimum password length:                              4",
);

/** What `net accounts` prints on a German Windows 11 workstation, with a minimum of twelve. */
const POLICY_GERMAN = `Erzwungene Abmeldung nach Ablauf der Zeit:           Nie
Minimales Kennwortalter (Tage):                       0
Maximales Kennwortalter (Tage):                       42
Minimale Kennwortlänge:                               12
Länge der Kennwortchronik:                            Keine
Sperrschwelle:                                        Nie
Sperrdauer (Minuten):                                 30
Zurücksetzungsdauer der Sperrung (Minuten):           30
Computerrolle:                                        ARBEITSSTATION
Der Befehl wurde erfolgreich ausgeführt.

`;

/** A localized line on its own, with no account table around it. */
const ONE_GERMAN_LINE = `Minimale Kennwortlänge:                               8
Der Befehl wurde erfolgreich ausgeführt.

`;

function succeeded(stdout: string, stderr = ""): ExecOutcome {
  return { stdout, stderr, exitCode: 0, durationMs: 190 };
}

function failed(
  stderr: string,
  error: NonNullable<ExecOutcome["error"]>,
  exitCode: number | null = 1,
): ExecOutcome {
  return { stdout: "", stderr, exitCode, error, durationMs: 170 };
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

describe("parsePasswordPolicy", () => {
  it("reports pass at the minimum length", () => {
    const result = parsePasswordPolicy(succeeded(POLICY_EIGHT), OBSERVED_AT);

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("enabled");
    expect(result.checkType).toBe("password_policy");
    expect(result.evidence).toEqual({
      command: "net accounts",
      exitCode: 0,
      stdout: POLICY_EIGHT,
      stderr: "",
      durationMs: 190,
    });
    expect(windowsPasswordPolicy.value(result)).toBe("8+");
  });

  it("reports fail for a readable minimum below eight", () => {
    const result = parsePasswordPolicy(succeeded(POLICY_FOUR), OBSERVED_AT);

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("disabled");
    expect(windowsPasswordPolicy.value(result)).toBe("Under 8");
  });

  it("reads the minimum password age line as a different line", () => {
    const onlyAge = `Minimum password age (days):                          0
The command completed successfully.

`;

    const result = parsePasswordPolicy(succeeded(onlyAge), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("reads the minimum length from its line position on a localized Windows", () => {
    expect(parsePasswordPolicy(succeeded(POLICY_GERMAN), OBSERVED_AT).status).toBe("pass");
    expect(
      parsePasswordPolicy(succeeded(POLICY_GERMAN.replace("12\n", "6\n")), OBSERVED_AT).status,
    ).toBe("fail");
  });

  it("reports unknown, never fail, on a localized output it cannot place", () => {
    const result = parsePasswordPolicy(succeeded(ONE_GERMAN_LINE), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("unrecognized_output");
  });

  it("reports unknown when the command prints nothing", () => {
    const result = parsePasswordPolicy(succeeded(""), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("empty_output");
  });

  it("reports unknown when net.exe cannot be started", () => {
    const result = parsePasswordPolicy(failed("", "not_found", null), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("command_failed");
    expect(result.evidence.exitCode).toBeNull();
  });

  it("reports unknown with the matching reason when the account database is denied", () => {
    const result = parsePasswordPolicy(
      failed("System error 5 has occurred.\r\n\r\nAccess is denied.", "failed"),
      OBSERVED_AT,
    );

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("permission_denied");
  });

  it("reports unknown when the command times out", () => {
    const result = parsePasswordPolicy(failed("", "timed_out", null), OBSERVED_AT);

    expect(result.status).toBe("unknown");
    expect(result.reason).toBe("timed_out");
  });
});

describe("windowsPasswordPolicy.run", () => {
  it("runs the fixed net.exe with accounts and no shell", async () => {
    const calls: Array<{
      command: string;
      args: readonly string[];
      timeoutMs: number;
    }> = [];

    const exec: ExecRunner = async (command, args, options) => {
      calls.push({ command, args, timeoutMs: options.timeoutMs });

      return succeeded(POLICY_EIGHT);
    };

    const result = await windowsPasswordPolicy.run(contextFor(exec));

    expect(calls).toEqual([
      {
        command: netPath(),
        args: ["accounts"],
        timeoutMs: PASSWORD_POLICY_TIMEOUT_MS,
      },
    ]);
    expect(result.status).toBe("pass");
    expect(result.evidence.command).toBe(PASSWORD_POLICY_COMMAND);
  });
});

describe("windowsPasswordPolicy copy", () => {
  it("rejects less than eight characters and accepts eight", () => {
    expect(MINIMUM_PASSWORD_LENGTH).toBe(8);
    expect(windowsPasswordPolicy.fix?.settingsUrls).toEqual(["ms-settings:signinoptions"]);
  });
});
