import type { DesktopEnvironment } from "../shared/desktop-environment.ts";
import { thrownMessage } from "../shared/errors.ts";
import type { CheckResult, DeviceCheckType, DevicePlatform } from "../shared/types.ts";
import { execRunner, type ExecRunner } from "./exec.ts";
import { checksFor } from "./registry.ts";
import type { CheckDefinition } from "./types.ts";

/**
 * Runs the checks this platform supports and the server expects.
 *
 * Every check runs at once under its own time budget. A check that throws, hangs past its budget
 * or answers with a malformed result is recorded as `unknown` with the error as its evidence.
 * The orchestrator is the last line: whatever a check does, it can never turn into a pass here.
 */

export interface RunAllChecksOptions {
  platform: DevicePlatform;
  /** The checks the server expects, from `expected_checks`. */
  expected: readonly DeviceCheckType[];
  checks?: readonly CheckDefinition[];
  exec?: ExecRunner;
  now?: () => Date;
  /** Aborts every running check, for example when the user signs out. */
  signal?: AbortSignal;
  /** The session's environment; a check never reads the process's own. */
  env?: DesktopEnvironment;
}

/** The agent's environment, read once for the checks that need the session's variables. */
function sessionEnvironment(): DesktopEnvironment {
  // The checks may not read the environment themselves; the agent hands its own session in here.
  return process.env;
}

function isCheckStatus(value: unknown): value is CheckResult["status"] {
  return value === "pass" || value === "fail" || value === "unknown";
}

function unknownResult(check: CheckDefinition, message: string, observedAt: string): CheckResult {
  return {
    checkType: check.type,
    status: "unknown",
    reason: "command_failed",
    evidence: {
      command: check.command,
      exitCode: null,
      stdout: "",
      stderr: message.slice(0, 1000),
      durationMs: 0,
    },
    observedAt,
  };
}

async function runOne(check: CheckDefinition, options: RunAllChecksOptions): Promise<CheckResult> {
  const now = options.now ?? (() => new Date());
  const budget = AbortSignal.timeout(check.timeoutMs + 1000);

  const signal = options.signal === undefined ? budget : AbortSignal.any([budget, options.signal]);

  const timedOut = new Promise<CheckResult>((resolve) => {
    signal.addEventListener(
      "abort",
      () =>
        resolve(
          unknownResult(check, `check ${check.type} did not finish in time`, now().toISOString()),
        ),
      { once: true },
    );
  });

  try {
    const result = await Promise.race([
      check.run({
        exec: options.exec ?? execRunner,
        now,
        signal,
        platform: options.platform,
        env: options.env ?? sessionEnvironment(),
      }),
      timedOut,
    ]);

    // A check that answers for another type, or with a status outside the tri-state, is not a
    // measurement of anything this agent can send.
    if (result.checkType !== check.type || !isCheckStatus(result.status)) {
      return unknownResult(
        check,
        `check ${check.type} returned a malformed result`,
        now().toISOString(),
      );
    }

    return result;
  } catch (error) {
    return unknownResult(check, thrownMessage(error), now().toISOString());
  }
}

export async function runAllChecks(options: RunAllChecksOptions): Promise<CheckResult[]> {
  const available = options.checks ?? checksFor(options.platform);

  const selected = available.filter((check) => options.expected.includes(check.type));

  const settled = await Promise.allSettled(selected.map((check) => runOne(check, options)));

  return settled.map((outcome, index) =>
    outcome.status === "fulfilled"
      ? outcome.value
      : unknownResult(selected[index]!, "The check failed.", new Date().toISOString()),
  );
}

/**
 * The check definition for a type on a platform, when this agent has one.
 *
 * The platform is required: one type has one definition per platform, with its own label,
 * sentence and fix, and a Mac's FileVault fix must never be offered on a PC.
 */
export function definitionFor(
  type: DeviceCheckType,
  platform: DevicePlatform,
): CheckDefinition | undefined {
  return checksFor(platform).find((check) => check.type === type);
}
