import type { StartBrowserSignin } from "@comp/core/api";
import type { BrowserCookie } from "@comp/core/evidence-capture";
import { Context, Effect, Layer, Redacted } from "effect";
import { AppConfig } from "../../config.ts";
import type { StoreError } from "../../platform/failures.ts";
import { Kv } from "../../platform/kv.ts";
import type { OpenedSignin } from "../browser-evidence/contracts.ts";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { StoreCall, WriteCall } from "../compliance/context.ts";
import { createCredentialSealer } from "../connections/credentials.ts";
import type { Actor } from "../records/record-writes.ts";
import type { PendingSave } from "./browser-signins-rules.ts";
import { SEALER_PURPOSE } from "./browser-signins-rules.ts";
import { pgBrowserSigninsStore } from "./browser-signins-store-pg.ts";

/**
 * The port for browser sign-ins (ADR 0058, spec 5): their rows, the save codes in Redis, and the
 * sealer that binds cookies to one sign-in. Each member call checks the caller and writes in one
 * transaction; `browser-signins-store-pg.ts` is the adapter.
 */

type Call<A> = Effect.Effect<A, StoreError>;

/** A member's own sign-in for a site, run in their desktop app. */
export interface ScheduleSignin {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly site: string;
  readonly signinUrl: string;
  readonly sealed: string;
  readonly now: Date;
}

export interface BrowserSigninsStoreService {
  /** A save as an owner or admin starts it: the checked input, and the sign-in it renews. */
  readonly prepareSave: (
    actor: Actor,
    input: typeof StartBrowserSignin.Type,
  ) => StoreCall<PendingSave>;
  readonly putCode: (key: string, pending: PendingSave, ttlSeconds: number) => Call<void>;
  /** Reads and deletes a save code's pending save, as stored. */
  readonly takeCode: (key: string) => Call<string | null>;
  /** Seals cookies for one sign-in. */
  readonly seal: (
    workspaceId: string,
    signinId: string,
    cookies: readonly BrowserCookie[],
  ) => Call<string>;
  /** Writes a save as its manager: a new sign-in, or a renewal that may restore a lost one. */
  readonly saveSealed: (
    pending: PendingSave,
    signinId: string,
    sealed: string,
  ) => WriteCall<{ readonly restored: boolean }>;
  readonly remove: (actor: Actor, id: string) => WriteCall<void>;
  readonly setRunner: (actor: Actor, id: string, runner: "sandbox" | "desktop") => WriteCall<void>;
  readonly createForSchedule: (signin: ScheduleSignin) => Call<void>;
  /** The sign-in with its cookies opened; paused first when its owner left the workspace. */
  readonly open: (workspaceId: string, signinId: string) => Call<OpenedSignin | null>;
  readonly useDesktop: (workspaceId: string, signinId: string) => Call<void>;
  /** Seals the cookies of its sites back, and records the use. */
  readonly saveRotated: (
    workspaceId: string,
    signinId: string,
    cookies: readonly BrowserCookie[],
    now: Date,
  ) => Call<void>;
  /** Sets `needs_login` with one `browser_signin.lost`; false when it already needed one. */
  readonly markLost: (workspaceId: string, signinId: string, now: Date) => Call<boolean>;
  /** Touches a sign-in that still needs one (`updated_at`); nothing for one that works. */
  readonly remind: (workspaceId: string, signinId: string, now: Date) => Call<void>;
  /** Sets a lost sign-in active with one `browser_signin.restored`; false when it was not lost. */
  readonly markWorking: (workspaceId: string, signinId: string, now: Date) => Call<boolean>;
}

export class BrowserSigninsStore extends Context.Service<
  BrowserSigninsStore,
  BrowserSigninsStoreService
>()("@comp/api/browser-signins/BrowserSigninsStore") {
  /** The Postgres adapter, with codes in Redis; needs `ComplianceKit` and `Kv`. */
  static readonly layer = Layer.effect(
    BrowserSigninsStore,
    Effect.gen(function* () {
      const config = yield* AppConfig;

      return pgBrowserSigninsStore(
        yield* ComplianceKit,
        yield* Kv,
        createCredentialSealer(Redacted.value(config.authSecret), SEALER_PURPOSE),
      );
    }),
  );
}
