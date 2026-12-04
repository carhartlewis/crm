import type { DeviceCheckedIn } from "@comp/core/api";
import { definitionFor } from "../checks/index.ts";
import { NEXT_CHECK_IN_FALLBACK_SECONDS } from "../shared/constants.ts";
import { thrownMessage } from "../shared/errors.ts";
import type {
  AgentSnapshot,
  CheckInStatus,
  CheckResult,
  CheckStatus,
  CheckView,
  DeviceCheckType,
  DevicePlatform,
  StoredEnrolment,
} from "../shared/types.ts";
import type { EnrolOutcome } from "./enrol.ts";
import type { CheckInOutcome } from "./reporter.ts";
import { toCheckIn } from "./reporter.ts";
import type { CycleOutcome } from "./scheduler.ts";
import type { AgentStore } from "./store.ts";

/**
 * The agent's state and its two actions, free of Electron: a check-in cycle (run the expected
 * checks, send them, keep the API's answer) and enrolment. `index.ts` wires it to the window,
 * the tray and the scheduler; every dependency is injected, so the whole flow is tested.
 */

export interface AgentDeps {
  readonly store: AgentStore;
  readonly platform: DevicePlatform;
  readonly agentVersion: string;
  readonly deviceName: string;
  readonly runChecks: (expected: readonly DeviceCheckType[]) => Promise<readonly CheckResult[]>;
  readonly osVersion: () => Promise<string | undefined>;
  readonly send: (token: string, body: ReturnType<typeof toCheckIn>) => Promise<CheckInOutcome>;
  readonly enrol: (signal: AbortSignal) => Promise<EnrolOutcome>;
  readonly now: () => Date;
  readonly onChange: (snapshot: AgentSnapshot) => void;
}

const API_LABELS: Readonly<Record<DeviceCheckType, string>> = {
  disk_encryption: "Disk encryption",
  screen_lock: "Screen lock",
  password_policy: "Password policy",
  firewall: "Firewall",
  antivirus: "Antivirus",
  os_up_to_date: "Operating system",
};

const STATUS_VALUES: Readonly<Record<CheckStatus, string>> = {
  pass: "Up to date",
  fail: "Out of date",
  unknown: "Unknown",
};

/** The local status of a set of results: any fail fails, all passes pass, else unknown. */
export function localStatus(results: readonly { readonly status: CheckStatus }[]): CheckStatus {
  if (results.some((result) => result.status === "fail")) return "fail";

  if (results.length === 0) return "unknown";

  return results.every((result) => result.status === "pass") ? "pass" : "unknown";
}

/** One check as the window shows it: the agent's own words, the API's verdict when it has one. */
export function checkViews(
  platform: DevicePlatform,
  results: readonly CheckResult[],
  answer: DeviceCheckedIn | null,
): CheckView[] {
  const kinds = answer ? answer.checks.map((check) => check.kind) : results.map((r) => r.checkType);

  return kinds.map((type): CheckView => {
    const result = results.find((candidate) => candidate.checkType === type);
    const judged = answer?.checks.find((check) => check.kind === type);
    const status = judged?.status ?? result?.status ?? "unknown";
    const definition = definitionFor(type, platform);

    if (definition && result) {
      const shown = { ...result, status };

      return {
        type,
        label: definition.label,
        status,
        value: definition.value(shown),
        sentence: definition.describe(shown),
        fix:
          status === "fail" && definition.fix
            ? { label: definition.fix.label, sentence: definition.fix.sentence }
            : null,
      };
    }

    return {
      type,
      label: API_LABELS[type],
      status,
      value: STATUS_VALUES[status],
      sentence:
        type === "os_up_to_date" && status === "fail"
          ? "Install the latest operating system update."
          : `${API_LABELS[type]}: ${STATUS_VALUES[status].toLowerCase()}.`,
      fix: null,
    };
  });
}

export function createAgent(deps: AgentDeps) {
  let enrolment: StoredEnrolment | null = null;
  let token: string | null = null;
  let results: readonly CheckResult[] = [];
  let answer: DeviceCheckedIn | null = null;
  let checkIn: CheckInStatus | null = null;
  let isChecking = false;
  let lastCheckedAt: string | null = null;
  let signIn: AbortController | null = null;
  let signInMessage: string | null = null;

  const snapshot = (): AgentSnapshot => ({
    agentVersion: deps.agentVersion,
    deviceName: deps.deviceName,
    screen: token ? "status" : signIn ? "browser" : "sign_in",
    signedIn: token !== null,
    workspaceName: enrolment?.workspaceName ?? null,
    personName: enrolment?.personName ?? null,
    status: token ? (answer?.status ?? localStatus(results)) : "signed_out",
    checks: token ? checkViews(deps.platform, results, answer) : [],
    checkIn,
    isChecking,
    lastCheckedAt,
    signInMessage,
  });

  const changed = () => deps.onChange(snapshot());

  const signOut = async (message: string) => {
    await deps.store.clear();
    enrolment = null;
    token = null;
    results = [];
    answer = null;
    signInMessage = message;
  };

  return {
    snapshot,

    /** Reads the stored enrolment; true when the device is enrolled. */
    load: async () => {
      const stored = await deps.store.load();

      enrolment = stored.token ? stored.enrolment : null;
      token = stored.enrolment ? stored.token : null;
      changed();

      return token !== null;
    },

    /** One check-in: the scheduler's cycle. */
    cycle: async (runId: string): Promise<CycleOutcome> => {
      if (!token || !enrolment) return { next: "stop" };

      isChecking = true;
      changed();

      try {
        results = await deps.runChecks(enrolment.expectedChecks);
        lastCheckedAt = deps.now().toISOString();

        const body = toCheckIn({
          runId,
          agentVersion: deps.agentVersion,
          osVersion: await deps.osVersion(),
          results,
        });

        const outcome = await deps.send(token, body);
        const attemptedAt = deps.now().toISOString();

        switch (outcome.kind) {
          case "delivered": {
            answer = outcome.answer;
            checkIn = { attemptedAt, delivered: true, httpStatus: 200 };
            enrolment = { ...enrolment, expectedChecks: [...outcome.answer.expected_checks] };
            await deps.store.saveEnrolment(enrolment);

            // A rotated token replaces the old one, which still works for a grace period.
            if (outcome.answer.token) {
              token = outcome.answer.token;
              await deps.store.saveToken(token);
            }

            return { next: "after", seconds: outcome.answer.next_check_in_seconds };
          }

          case "unauthorized":
            checkIn = { attemptedAt, delivered: false, httpStatus: 401 };
            await signOut("This device was disconnected from its workspace. Sign in again.");

            return { next: "stop" };
          case "rejected":
            checkIn = {
              attemptedAt,
              delivered: false,
              httpStatus: outcome.httpStatus,
              message: outcome.message,
            };

            return { next: "after", seconds: NEXT_CHECK_IN_FALLBACK_SECONDS };
          case "retry":
            checkIn =
              outcome.httpStatus === null
                ? { attemptedAt, delivered: false, message: outcome.message }
                : {
                    attemptedAt,
                    delivered: false,
                    httpStatus: outcome.httpStatus,
                    message: outcome.message,
                  };

            return { next: "retry" };
        }
      } catch (error) {
        checkIn = {
          attemptedAt: deps.now().toISOString(),
          delivered: false,
          message: thrownMessage(error),
        };

        return { next: "retry" };
      } finally {
        isChecking = false;
        changed();
      }
    },

    /** Enrols through the browser; true when the device is enrolled. */
    signIn: async () => {
      signIn?.abort();

      const controller = new AbortController();

      signIn = controller;
      signInMessage = null;
      changed();

      const outcome = await deps.enrol(controller.signal);

      if (signIn !== controller) return false;

      signIn = null;

      if (outcome.status === "enrolled") {
        try {
          await deps.store.save(outcome.enrolment, outcome.token);
          enrolment = outcome.enrolment;
          token = outcome.token;
        } catch (error) {
          signInMessage = thrownMessage(error);
        }
      } else if (outcome.status === "failed") {
        signInMessage = outcome.message;
      }

      changed();

      return token !== null;
    },

    cancelSignIn: () => {
      signIn?.abort();
      signIn = null;
      changed();
    },
  };
}
