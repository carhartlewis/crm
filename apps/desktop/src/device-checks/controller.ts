import type { EnrolDevice } from "@comp/core/api";
import { type DeviceFacts, enrolBody, type RedeemOutcome } from "./enrolment.ts";
import { challengeOf, createVerifier } from "./pkce.ts";
import { type CheckInOutcome, toCheckIn } from "./reporter.ts";
import { createScheduler, type CycleOutcome, type Timers } from "./scheduler.ts";
import {
  ENROLMENT_REQUEST_INTERVAL_MS,
  FIRST_CHECK_DELAY_MS,
  NEXT_CHECK_IN_FALLBACK_SECONDS,
} from "./shared/constants.ts";
import { thrownMessage } from "./shared/errors.ts";
import type { CheckResult, DeviceAccount, DeviceCheckType, StoredDevice } from "./shared/types.ts";
import type { DeviceTokenStore } from "./store.ts";

/**
 * Device checks in the desktop app's main process (ADR 0056), free of Electron so the whole flow
 * is tested. The window says who is signed in (`setAccount`). For a member and workspace with a
 * stored token, the checks run shortly after and then on the API's interval. Without one, main
 * makes a PKCE verifier, sends the window only its challenge (`requestCode`), and trades the code
 * the window hands back (`enrol`) with the verifier for a token. A sign-out or a workspace switch
 * stops the old pair's checks; a 401 drops the pair's token and asks for a new enrolment.
 */

export interface DeviceChecksDeps {
  readonly store: DeviceTokenStore;
  readonly appVersion: string;
  /** This device for enrolment; null when its hardware id cannot be read. */
  readonly deviceFacts: () => Promise<DeviceFacts | null>;
  /**
   * Asks the window for an enrolment code bound to `challenge`. Never carries the verifier.
   * False when no window could take the request.
   */
  readonly requestCode: (challenge: string) => boolean;
  /** `POST /api/device-agent/enrolments`. */
  readonly redeem: (body: typeof EnrolDevice.Type) => Promise<RedeemOutcome>;
  readonly runChecks: (expected: readonly DeviceCheckType[]) => Promise<readonly CheckResult[]>;
  readonly osVersion: () => Promise<string | undefined>;
  readonly send: (token: string, body: ReturnType<typeof toCheckIn>) => Promise<CheckInOutcome>;
  readonly newRunId: () => string;
  readonly timers: Timers;
  /** Epoch milliseconds. */
  readonly now: () => number;
  readonly random?: (bytes: Uint8Array) => Uint8Array;
  readonly firstCheckDelayMs?: number;
  readonly log: (message: string) => void;
}

/** An enrolment main asked the window for. The verifier stays here. */
interface PendingEnrolment {
  readonly challenge: string;
  readonly verifier: string;
  readonly facts: DeviceFacts;
}

/** Everything about one member and workspace while the window is signed in as them. */
interface Pair {
  readonly account: DeviceAccount;
  ended: boolean;
  device: StoredDevice | null;
  pending: PendingEnrolment | null;
  requestedAt: number | null;
  redeeming: boolean;
  /** 401s since the last delivered check-in; only the first asks for a new enrolment at once. */
  refusals: number;
  cancelStart: (() => void) | null;
  readonly scheduler: ReturnType<typeof createScheduler>;
}

export const sameAccount = (a: DeviceAccount | null, b: DeviceAccount | null) =>
  a === b || (a !== null && b !== null && a.userId === b.userId && a.workspaceId === b.workspaceId);

export function createDeviceChecks(deps: DeviceChecksDeps) {
  let pair: Pair | null = null;
  const firstCheckDelay = deps.firstCheckDelayMs ?? FIRST_CHECK_DELAY_MS;

  const end = (ending: Pair) => {
    ending.ended = true;
    ending.pending = null;
    ending.scheduler.stop();
    ending.cancelStart?.();
    ending.cancelStart = null;
  };

  const startChecks = (current: Pair, delayMs: number) => {
    current.cancelStart?.();
    current.cancelStart = deps.timers.set(() => {
      current.cancelStart = null;

      if (!current.ended) void current.scheduler.start();
    }, delayMs);
  };

  /** Asks the window for a code, unless one was asked for recently (`force` skips that wait). */
  const requestEnrolment = async (current: Pair, force: boolean) => {
    if (current.ended || current.device || current.redeeming) return;

    const asked = current.requestedAt;

    if (!force && asked !== null && deps.now() - asked < ENROLMENT_REQUEST_INTERVAL_MS) return;

    const facts = await deps.deviceFacts();

    if (!facts) {
      deps.log("device checks: this computer's hardware id could not be read");
      current.requestedAt = deps.now();

      return;
    }

    const verifier = createVerifier(deps.random);
    const challenge = await challengeOf(verifier);

    if (current.ended || current.device) return;

    current.pending = { challenge, verifier, facts };

    if (deps.requestCode(challenge)) current.requestedAt = deps.now();
  };

  const cycle = async (current: Pair, runId: string): Promise<CycleOutcome> => {
    const device = current.device;

    if (current.ended || !device) return { next: "stop" };

    try {
      const results = await deps.runChecks(device.expectedChecks);

      const body = toCheckIn({
        runId,
        agentVersion: deps.appVersion,
        osVersion: await deps.osVersion(),
        results,
      });

      const outcome = await deps.send(device.token, body);

      switch (outcome.kind) {
        case "delivered": {
          current.refusals = 0;

          const next: StoredDevice = {
            deviceId: device.deviceId,
            // A rotated token replaces the old one, which still works for a grace period.
            token: outcome.answer.token ?? device.token,
            expectedChecks: [...outcome.answer.expected_checks],
          };

          current.device = next;
          await deps.store
            .save(current.account, next)
            .catch((error: Parameters<typeof thrownMessage>[0]) => {
              deps.log(`device checks: could not keep the token (${thrownMessage(error)})`);
            });

          return { next: "after", seconds: outcome.answer.next_check_in_seconds };
        }

        case "unauthorized":
          // The device was removed, or its person left: this token is done.
          current.device = null;
          current.refusals += 1;
          await deps.store.remove(current.account).catch(() => undefined);

          if (current.refusals === 1) await requestEnrolment(current, true);

          return { next: "stop" };
        case "rejected":
          deps.log(`device checks: the API refused a check-in (${outcome.httpStatus})`);

          return { next: "after", seconds: NEXT_CHECK_IN_FALLBACK_SECONDS };
        case "retry":
          return { next: "retry" };
      }
    } catch (error) {
      deps.log(`device checks: ${thrownMessage(error)}`);

      return { next: "retry" };
    }
  };

  const open = (account: DeviceAccount): Pair => {
    const opened: Pair = {
      account,
      ended: false,
      device: null,
      pending: null,
      requestedAt: null,
      redeeming: false,
      refusals: 0,
      cancelStart: null,
      scheduler: createScheduler({
        runCycle: (runId) => cycle(opened, runId),
        newRunId: deps.newRunId,
        timers: deps.timers,
      }),
    };

    return opened;
  };

  return {
    /**
     * Who is signed in in the window, or null. The window says it on load and whenever its
     * session is read again; the same account again only retries a missing enrolment.
     */
    setAccount: async (account: DeviceAccount | null) => {
      if (pair && sameAccount(pair.account, account)) {
        await requestEnrolment(pair, false);

        return;
      }

      if (pair) end(pair);

      pair = null;

      if (!account) return;

      const current = open(account);

      pair = current;

      const stored = await deps.store.load(account).catch(() => null);

      if (current.ended) return;

      if (stored) {
        current.device = stored;
        startChecks(current, firstCheckDelay);

        return;
      }

      await requestEnrolment(current, true);
    },

    /**
     * The window's code for main's challenge. The pending enrolment is used once: a second call,
     * a stale challenge, or a code for a pair that is no longer signed in does nothing.
     */
    enrol: async (challenge: string, code: string) => {
      const current = pair;
      const pending = current?.pending;

      if (!current || !pending || pending.challenge !== challenge) return false;

      current.pending = null;
      current.redeeming = true;

      const outcome = await deps
        .redeem(
          enrolBody({
            code,
            verifier: pending.verifier,
            facts: pending.facts,
            appVersion: deps.appVersion,
          }),
        )
        .finally(() => {
          current.redeeming = false;
        });

      if (outcome.status === "failed") {
        deps.log(`device checks: enrolment failed (${outcome.message})`);

        return false;
      }

      // The token belongs to the pair the code was asked for, even if the window moved on.
      await deps.store
        .save(current.account, outcome.device)
        .catch((error: Parameters<typeof thrownMessage>[0]) => {
          deps.log(`device checks: could not keep the token (${thrownMessage(error)})`);
        });

      if (current.ended) return false;

      current.device = outcome.device;
      startChecks(current, 0);

      return true;
    },

    /** Stops every check; the app is quitting. */
    stop: () => {
      if (pair) end(pair);

      pair = null;
    },
  };
}

export type DeviceChecks = ReturnType<typeof createDeviceChecks>;
