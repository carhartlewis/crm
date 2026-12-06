import {
  type BrowserSigninCode,
  type BrowserSigninSaved,
  Invalid,
  type SaveBrowserSignin,
  type StartBrowserSignin,
  Unauthorized,
} from "@comp/core/api";
import { type BrowserCookie, hostInSites } from "@comp/core/evidence-capture";
import { createId, ID_PREFIXES, isRecordId } from "@comp/core/ids";
import { Cause, Clock, Context, DateTime, Effect, Layer, Option } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import type { SigninVault } from "../browser-evidence/contracts.ts";
import { CaptureRuns } from "../browser-evidence/step/capture-runs.ts";
import { type ComplianceError, txidOf } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import {
  BROWSER_SIGNIN_CODE_PREFIX,
  BROWSER_SIGNIN_CODE_TTL_SECONDS,
  codeKey,
  cookiesFor,
  decodePending,
  hostOf,
  newSaveCode,
} from "./browser-signins-rules.ts";
import { BrowserSigninsStore } from "./browser-signins-store.ts";

export {
  BROWSER_SIGNIN_CODE_PREFIX,
  BROWSER_SIGNIN_CODE_TTL_SECONDS,
  cookiesFor,
  signinAssociatedData,
} from "./browser-signins-rules.ts";

/**
 * Browser sign-ins (ADR 0058, spec 5). An owner or admin saves the session cookies of one account
 * on one site so scheduled captures can run without the desktop app. The window asks for a
 * single-use code with its session; the desktop app's main process reads the chat partition's
 * cookies and sends them with that code, so cookies never pass through the window, the agent, a
 * shape, a log or a step token. They are sealed with AES-256-GCM (the connection sealer, purpose
 * `browser-signin`) and bound to `browser-signin:<workspaceId>:<signinId>`; only the browser
 * runner opens them, through `SigninVault`.
 */

export interface BrowserSigninsService extends SigninVault {
  /** A single-use code for one save, for owners and admins. */
  readonly startSave: (
    actor: Actor,
    input: typeof StartBrowserSignin.Type,
  ) => Effect.Effect<typeof BrowserSigninCode.Type, ComplianceError>;
  /** Takes a code once and saves the cookies it may keep. */
  readonly save: (
    input: typeof SaveBrowserSignin.Type,
  ) => Effect.Effect<typeof BrowserSigninSaved.Type, Unauthorized | Invalid>;
  /** Removes a sign-in, for owners and admins. */
  readonly remove: (actor: Actor, id: string) => Effect.Effect<{ txid: number }, ComplianceError>;
  /**
   * A member's own sign-in for a site, made when they schedule a capture of a page they opened in
   * their chat's browser: it runs in their desktop app, where that session lives, so nothing is
   * saved first. Membership is the caller's to check.
   */
  readonly forSchedule: (input: {
    readonly workspaceId: string;
    readonly userId: string;
    readonly site: string;
    readonly signinUrl: string;
  }) => Effect.Effect<string>;
  /** Where its captures run (ADR 0058), for owners and admins. */
  readonly setRunner: (
    actor: Actor,
    id: string,
    runner: "sandbox" | "desktop",
  ) => Effect.Effect<{ txid: number }, ComplianceError>;
}

/** Logs a failure of best-effort work instead of failing the caller; interruption still stops it. */
const logFailure = (label: string) =>
  Effect.catchCause((cause: Cause.Cause<never>) =>
    Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.logWarning(label, cause),
  );

export class BrowserSignins extends Context.Service<BrowserSignins, BrowserSigninsService>()(
  "@comp/api/browser-signins/BrowserSignins",
) {
  /** Needs `BrowserSigninsStore` and `CaptureRuns`. */
  static readonly layer = Layer.effect(
    BrowserSignins,
    Effect.gen(function* () {
      const store = yield* BrowserSigninsStore;
      const captureRuns = yield* CaptureRuns;

      const startSave = Effect.fn("BrowserSignins.startSave")(function* (
        actor: Actor,
        input: typeof StartBrowserSignin.Type,
      ) {
        const pending = yield* store.prepareSave(actor, input);
        const code = newSaveCode();

        yield* store.putCode(codeKey(code), pending, BROWSER_SIGNIN_CODE_TTL_SECONDS);

        const now = yield* Clock.currentTimeMillis;

        return {
          code,
          expires_at: new Date(now + BROWSER_SIGNIN_CODE_TTL_SECONDS * 1000).toISOString(),
          site: pending.site,
        };
      }, dieOnStoreError);

      const save = Effect.fn("BrowserSignins.save")(function* (
        input: typeof SaveBrowserSignin.Type,
      ) {
        const stored = input.code.startsWith(`${BROWSER_SIGNIN_CODE_PREFIX}_`)
          ? yield* store.takeCode(codeKey(input.code))
          : null;

        const pending = stored === null ? null : Option.getOrNull(decodePending(stored));

        if (pending === null)
          return yield* new Unauthorized({
            message: "The sign-in code is not valid. Start saving the sign-in again.",
          });

        const sites = [pending.site];

        // An unreadable page address fails the check.
        if (!hostInSites(hostOf(input.url), sites))
          return yield* new Invalid({ message: `Open ${pending.site} in the browser first.` });

        const cookies = cookiesFor(input.cookies, sites);

        if (cookies.length === 0)
          return yield* new Invalid({
            message: `There is no sign-in for ${pending.site} in this browser yet. Sign in, then save again.`,
          });

        const signinId = pending.signinId ?? createId(ID_PREFIXES.browser_signin);
        const sealed = yield* store.seal(pending.workspaceId, signinId, cookies);

        const written = yield* store
          .saveSealed(pending, signinId, sealed)
          .pipe(
            Effect.catchTag(["NotFound", "NoActiveWorkspace", "Forbidden"], (error) =>
              Effect.fail(new Unauthorized({ message: error.message })),
            ),
          );

        // The save stands even when its waiting captures could not be woken.
        if (written.result.restored)
          yield* captureRuns
            .resumeSignin(pending.workspaceId, signinId)
            .pipe(logFailure("browser sign-ins: resuming waiting captures failed"));

        return { id: signinId, txid: written.txid };
      }, dieOnStoreError);

      const remove = Effect.fn("BrowserSignins.remove")(function* (actor: Actor, id: string) {
        return txidOf(yield* store.remove(actor, id));
      }, dieOnStoreError);

      const forSchedule = Effect.fn("BrowserSignins.forSchedule")(function* (input: {
        readonly workspaceId: string;
        readonly userId: string;
        readonly site: string;
        readonly signinUrl: string;
      }) {
        const id = createId(ID_PREFIXES.browser_signin);
        const sealed = yield* store.seal(input.workspaceId, id, []);

        yield* store.createForSchedule({ ...input, id, sealed, now: yield* DateTime.nowAsDate });

        return id;
      }, dieOnStoreError);

      const setRunner = Effect.fn("BrowserSignins.setRunner")(function* (
        actor: Actor,
        id: string,
        runner: "sandbox" | "desktop",
      ) {
        return txidOf(yield* store.setRunner(actor, id, runner));
      }, dieOnStoreError);

      const open = Effect.fn("BrowserSignins.open")(function* (
        workspaceId: string,
        signinId: string,
      ) {
        if (!isRecordId(ID_PREFIXES.browser_signin, signinId)) return null;

        return yield* store.open(workspaceId, signinId);
      }, dieOnStoreError);

      const useDesktop = Effect.fn("BrowserSignins.useDesktop")(function* (
        workspaceId: string,
        signinId: string,
      ) {
        yield* store.useDesktop(workspaceId, signinId);
      }, dieOnStoreError);

      const saveRotated = Effect.fn("BrowserSignins.saveRotated")(function* (
        workspaceId: string,
        signinId: string,
        cookies: readonly BrowserCookie[],
      ) {
        yield* store.saveRotated(workspaceId, signinId, cookies, yield* DateTime.nowAsDate);
      }, dieOnStoreError);

      const markLost = Effect.fn("BrowserSignins.markLost")(function* (
        workspaceId: string,
        signinId: string,
      ) {
        yield* store.markLost(workspaceId, signinId, yield* DateTime.nowAsDate);
      }, dieOnStoreError);

      const remind = Effect.fn("BrowserSignins.remind")(function* (
        workspaceId: string,
        signinId: string,
      ) {
        yield* store.remind(workspaceId, signinId, yield* DateTime.nowAsDate);
      }, dieOnStoreError);

      const markWorking = Effect.fn("BrowserSignins.markWorking")(function* (
        workspaceId: string,
        signinId: string,
      ) {
        const restored = yield* store.markWorking(workspaceId, signinId, yield* DateTime.nowAsDate);

        if (restored) yield* captureRuns.resumeSignin(workspaceId, signinId);
      }, dieOnStoreError);

      return BrowserSignins.of({
        startSave,
        save,
        remove,
        forSchedule,
        setRunner,
        open,
        useDesktop,
        saveRotated,
        markLost,
        remind,
        markWorking,
      });
    }),
  );
}
