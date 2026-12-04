import type { DeviceCheckedIn, EnrolDevice } from "@comp/core/api";
import type { DeviceChecksState, DeviceChecksStatus } from "@comp/core/desktop";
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
 * stops the old pair's checks; a 401 drops the pair's token and asks for a new enrolment. Each
 * change of where this computer stands goes to `report`, for the window's Devices tab.
 */

/**
 * Without a keystore the checks still run, but the token stays in memory (a token on disk would
 * sit unguarded), so the computer enrols again each time the app opens.
 */
export const NO_KEYSTORE_MESSAGE =
  "This computer has no system keychain Comp AI can use, so it keeps the device token only while Comp AI is open and adds this computer again next time.";

/** The token could not be written for another reason; it still works until the app quits. */
export const TOKEN_NOT_KEPT_MESSAGE =
  "Comp AI couldn't keep this computer's device token, so it adds this computer again next time it opens.";

/** Why checks can't run without a hardware id: the API tells computers apart by it. */
export const NO_HARDWARE_ID_MESSAGE = "Comp AI couldn't read this computer's hardware id.";

/** Before the window says who is signed in. */
export const SIGNED_OUT_STATE: DeviceChecksState = {
  status: "signed-out",
  account: null,
  checkedInAt: null,
  message: null,
};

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
  /** Sends one check-in; `signal` aborts when the pair ends (sign-out, workspace switch, quit). */
  readonly send: (
    token: string,
    body: ReturnType<typeof toCheckIn>,
    signal: AbortSignal,
  ) => Promise<CheckInOutcome>;
  readonly newRunId: () => string;
  readonly timers: Timers;
  /** Epoch milliseconds. */
  readonly now: () => number;
  readonly random?: (bytes: Uint8Array) => Uint8Array;
  readonly firstCheckDelayMs?: number;
  readonly log: (message: string) => void;
  /** Called with each new state of this computer's checks; main sends it to the window. */
  readonly report?: (state: DeviceChecksState) => void;
  /**
   * Scheduled captures the check-in answer brought for this member (ADR 0058); main runs them
   * in the member's browser partition and posts each result with the token.
   */
  readonly onCaptureJobs?: (input: {
    readonly token: string;
    readonly account: DeviceAccount;
    readonly jobs: NonNullable<DeviceCheckedIn["capture_jobs"]>;
  }) => void;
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
  /** Aborted when the pair ends, so a check-in already on the wire stops too. */
  readonly ending: AbortController;
  device: StoredDevice | null;
  pending: PendingEnrolment | null;
  requestedAt: number | null;
  /** A code request is being prepared (device facts, PKCE); another waits for it. */
  requesting: boolean;
  redeeming: boolean;
  /** 401s since the last delivered check-in; only the first asks for a new enrolment at once. */
  refusals: number;
  /** Epoch milliseconds of the pair's last delivered check-in since launch. */
  checkedInAt: number | null;
  /** Why the pair's token lives only in memory, or null when it is kept. */
  unkept: string | null;
  cancelStart: (() => void) | null;
  readonly scheduler: ReturnType<typeof createScheduler>;
}

export const sameAccount = (a: DeviceAccount | null, b: DeviceAccount | null) =>
  a === b || (a !== null && b !== null && a.userId === b.userId && a.workspaceId === b.workspaceId);

export function createDeviceChecks(deps: DeviceChecksDeps) {
  let pair: Pair | null = null;
  let state = SIGNED_OUT_STATE;
  const firstCheckDelay = deps.firstCheckDelayMs ?? FIRST_CHECK_DELAY_MS;

  const publish = (next: DeviceChecksState) => {
    state = next;
    deps.report?.(next);
  };

  /** The signed-in pair's state; a pair that ended says nothing. */
  const show = (current: Pair, status: DeviceChecksStatus, message: string | null = null) => {
    if (pair !== current || current.ended) return;

    publish({ status, account: current.account, checkedInAt: current.checkedInAt, message });
  };

  /** Enrolled, saying why the token isn't kept when it lives only in memory. */
  const showEnrolled = (current: Pair) => show(current, "enrolled", current.unkept);

  /**
   * Keeps the pair's token. When it can't (no keystore, or the write failed), the checks go on
   * with the token in memory, and the reason is shown with the enrolled state.
   */
  const keep = async (current: Pair, device: StoredDevice) => {
    try {
      await deps.store.save(current.account, device);
      current.unkept = null;
    } catch (error) {
      deps.log(`device checks: could not keep the token (${thrownMessage(error)})`);
      current.unkept = (await deps.store.available().catch(() => false))
        ? TOKEN_NOT_KEPT_MESSAGE
        : NO_KEYSTORE_MESSAGE;
    }
  };

  const end = (ending: Pair) => {
    ending.ended = true;
    ending.ending.abort();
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
    if (current.ended || current.device || current.redeeming || current.requesting) return;

    const asked = current.requestedAt;

    if (!force && asked !== null && deps.now() - asked < ENROLMENT_REQUEST_INTERVAL_MS) return;

    current.requesting = true;

    try {
      const facts = await deps.deviceFacts();

      if (!facts) {
        deps.log("device checks: this computer's hardware id could not be read");
        current.requestedAt = deps.now();
        show(current, "unavailable", NO_HARDWARE_ID_MESSAGE);

        return;
      }

      const verifier = createVerifier(deps.random);
      const challenge = await challengeOf(verifier);

      // A code redeemed meanwhile already enrols this pair; a second would rotate its token.
      if (current.ended || current.device || current.redeeming) return;

      current.pending = { challenge, verifier, facts };
      show(current, "enrolling");

      if (deps.requestCode(challenge)) current.requestedAt = deps.now();
    } finally {
      current.requesting = false;
    }
  };

  const cycle = async (current: Pair, runId: string): Promise<CycleOutcome> => {
    const device = current.device;

    if (current.ended || !device) return { next: "stop" };

    try {
      const results = await deps.runChecks(device.expectedChecks);
      const osVersion = await deps.osVersion();

      // The checks take seconds: a sign-out or a workspace switch meanwhile sends nothing.
      if (current.ended) return { next: "stop" };

      const body = toCheckIn({ runId, agentVersion: deps.appVersion, osVersion, results });

      // A rotated token that arrives after the pair ended is still kept for that pair.
      const outcome = await deps.send(device.token, body, current.ending.signal);

      switch (outcome.kind) {
        case "delivered": {
          current.refusals = 0;
          current.checkedInAt = deps.now();

          const next: StoredDevice = {
            deviceId: device.deviceId,
            // A rotated token replaces the old one, which still works for a grace period.
            token: outcome.answer.token ?? device.token,
            expectedChecks: [...outcome.answer.expected_checks],
          };

          current.device = next;
          await keep(current, next);
          showEnrolled(current);

          const jobs = outcome.answer.capture_jobs ?? [];

          if (jobs.length > 0 && !current.ended)
            deps.onCaptureJobs?.({ token: next.token, account: current.account, jobs });

          return { next: "after", seconds: outcome.answer.next_check_in_seconds };
        }

        case "unauthorized":
          // The device was removed, or its person left: this token is done.
          current.device = null;
          current.refusals += 1;
          show(current, "enrolling");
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
      ending: new AbortController(),
      device: null,
      pending: null,
      requestedAt: null,
      requesting: false,
      redeeming: false,
      refusals: 0,
      checkedInAt: null,
      unkept: null,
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

      if (!account) {
        publish(SIGNED_OUT_STATE);

        return;
      }

      const current = open(account);

      pair = current;

      const stored = await deps.store.load(account).catch(() => null);

      if (current.ended) return;

      if (stored) {
        current.device = stored;
        show(current, "enrolled");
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

      // The API mints the code for the session's active workspace, which can move on before
      // the window's cached session does: a token for another workspace is never this pair's.
      if (outcome.workspaceId !== current.account.workspaceId) {
        deps.log("device checks: the enrolment was for another workspace, so it was not kept");

        return false;
      }

      // The token belongs to the pair the code was asked for, even if the window moved on.
      await keep(current, outcome.device);

      if (current.ended) return false;

      current.device = outcome.device;
      showEnrolled(current);
      startChecks(current, 0);

      return true;
    },

    /** Where this computer's checks stand now. */
    state: () => state,

    /** Stops every check; the app is quitting. */
    stop: () => {
      if (pair) end(pair);

      pair = null;
    },
  };
}

export type DeviceChecks = ReturnType<typeof createDeviceChecks>;
