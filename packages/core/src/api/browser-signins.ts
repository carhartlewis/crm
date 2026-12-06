import { Schema } from "effect";
import {
  BROWSER_SIGNIN_RUNNERS,
  BROWSER_SIGNIN_STATUSES,
  BrowserCookies,
} from "../evidence-capture/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ComplianceErrors } from "./compliance-common.ts";
import { Authentication } from "./authentication.ts";
import { Invalid, Unauthorized } from "./errors.ts";
import { TxId } from "./record-endpoints.ts";

// ─── Browser sign-ins (ADR 0058) ─────────────────────────────────────────────────────────────

/**
 * A code for one save of a browser sign-in. Owners and admins ask for it with their session; the
 * desktop app's main process sends it with the cookies, so cookies never pass through the window.
 * `signin_id` renews that sign-in (Sign in again) instead of saving a new one.
 */
export const StartBrowserSignin = Schema.Struct({
  label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  signin_url: Schema.String.check(Schema.isMaxLength(4096)),
  account: Schema.optional(Schema.NullOr(Schema.String.check(Schema.isMaxLength(200)))),
  signin_id: Schema.optional(Schema.String),
});

export const BrowserSigninCode = Schema.Struct({
  /** `bsc1_…`; works once, for 10 minutes. */
  code: Schema.String,
  expires_at: Schema.String,
  /** The site the cookies are kept for, such as `google.com`. */
  site: Schema.String,
});

/** What the desktop app's main process sends: the code, the page it read and the cookies. */
export const SaveBrowserSignin = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(200)),
  url: Schema.String.check(Schema.isMaxLength(4096)),
  cookies: BrowserCookies,
});

export const BrowserSigninSaved = Schema.Struct({
  id: Schema.String,
  txid: Schema.Number,
});

/** A browser sign-in as the shape syncs it: never its sealed cookies. */
export const BrowserSigninInfo = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  owner_user_id: Schema.NullOr(Schema.String),
  label: Schema.String,
  sites: Schema.Array(Schema.String),
  signin_url: Schema.String,
  account: Schema.NullOr(Schema.String),
  status: Schema.Literals(BROWSER_SIGNIN_STATUSES),
  runner: Schema.Literals(BROWSER_SIGNIN_RUNNERS),
  lost_at: Schema.NullOr(Schema.String),
  last_used_at: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
});

export type BrowserSigninInfo = typeof BrowserSigninInfo.Type;

/**
 * Browser sign-ins (ADR 0058). Owners and admins start a save and remove a sign-in with their
 * session; the save itself is authenticated by its single-use code alone.
 */
export class BrowserSigninsApi extends HttpApiGroup.make("browserSignins")
  .add(
    HttpApiEndpoint.post("startSave", "/codes", {
      payload: StartBrowserSignin,
      success: BrowserSigninCode,
      error: ComplianceErrors,
    }).middleware(Authentication),
    HttpApiEndpoint.post("save", "/", {
      payload: SaveBrowserSignin,
      success: BrowserSigninSaved,
      error: [Unauthorized, Invalid],
    }),
    HttpApiEndpoint.delete("remove", "/:id", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }).middleware(Authentication),
    HttpApiEndpoint.patch("setRunner", "/:id", {
      params: { id: Schema.String },
      payload: Schema.Struct({ runner: Schema.Literals(BROWSER_SIGNIN_RUNNERS) }),
      success: TxId,
      error: ComplianceErrors,
    }).middleware(Authentication),
  )
  .prefix("/browser-signins") {}

/** Without `sealed`. */
export const BROWSER_SIGNINS_SYNC_PATH = "/api/shapes/browser-signins";
