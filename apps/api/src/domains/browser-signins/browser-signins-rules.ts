import {
  BROWSER_SIGNIN_STATUSES,
  browserSigninAccountProblem,
  browserSigninLabelProblem,
  type BrowserCookie,
  BrowserCookies,
  hostInSites,
  registrableDomain,
} from "@comp/core/evidence-capture";
import { Option, Schema } from "effect";
import type { OpenedSignin } from "../browser-evidence/contracts.ts";
import { invalid } from "../compliance/context.ts";
import { hashSecret } from "../devices/tokens.ts";

/**
 * The rules of browser sign-ins (ADR 0058, spec 5) that need no database: save codes, what a
 * sealed sign-in is bound to, which cookies it keeps, and the checks the save form shares. The
 * checks throw a `Refusal` for the transaction that calls them (`browser-signins-store-pg.ts`).
 */

/** How long a save code works. */
export const BROWSER_SIGNIN_CODE_TTL_SECONDS = 600;

export const BROWSER_SIGNIN_CODE_PREFIX = "bsc1";

export const SEALER_PURPOSE = "browser-signin";

/** What a sealed sign-in is bound to. */
export const signinAssociatedData = (workspaceId: string, signinId: string) =>
  `browser-signin:${workspaceId}:${signinId}`;

/** What a save code stands for: one member, one workspace, one site, maybe one sign-in to renew. */
export const PendingSave = Schema.Struct({
  workspaceId: Schema.String,
  userId: Schema.String,
  site: Schema.String,
  signinId: Schema.NullOr(Schema.String),
  label: Schema.String,
  account: Schema.NullOr(Schema.String),
  signinUrl: Schema.String,
});

export type PendingSave = typeof PendingSave.Type;

export const decodePending = Schema.decodeUnknownOption(Schema.fromJsonString(PendingSave));

export const decodeCookies = Schema.decodeUnknownOption(Schema.fromJsonString(BrowserCookies));

/** Where a save code's pending save waits: under its hash, never the code itself. */
export const codeKey = (code: string) => `browser-signin:code:${hashSecret(code)}`;

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** A new single-use save code. */
export const newSaveCode = () =>
  `${BROWSER_SIGNIN_CODE_PREFIX}_${base64url(crypto.getRandomValues(new Uint8Array(32)))}`;

/** A sign-in's label, trimmed and checked by the rule the form shares. */
export function labelOf(value: string) {
  const problem = browserSigninLabelProblem(value);

  if (problem) throw invalid(problem);

  return value.trim();
}

/** A sign-in's account, trimmed, or null when empty. */
export function accountOf(value: string | null | undefined) {
  const problem = browserSigninAccountProblem(value ?? "");

  if (problem) throw invalid(problem);

  return value?.trim() || null;
}

/** An `https` sign-in page and the site its cookies are kept for. */
export function siteOf(address: string) {
  let url: URL;

  try {
    url = new URL(address.trim());
  } catch {
    throw invalid("Use the address of the site's sign-in page.");
  }

  if (url.protocol !== "https:") throw invalid("Use an https address.");

  const site = registrableDomain(url.hostname);

  if (!site) throw invalid("Use the address of a public site.");

  return { url: url.href, site };
}

/** The cookies a sign-in keeps: only those of its sites and their subdomains. */
export function cookiesFor(cookies: readonly BrowserCookie[], sites: readonly string[]) {
  return cookies.filter((cookie) => hostInSites(cookie.domain, sites));
}

/** A page address's host, or "" when it does not read. */
export function hostOf(address: string) {
  try {
    return new URL(address).hostname;
  } catch {
    return "";
  }
}

const decodeSites = Schema.decodeUnknownOption(Schema.Array(Schema.String));
const decodeStatus = Schema.decodeUnknownOption(Schema.Literals(BROWSER_SIGNIN_STATUSES));

/** A row's sites; none when the stored JSON is not a list of sites. */
export const sitesOf = (row: { readonly sites: unknown }): readonly string[] =>
  Option.getOrElse(decodeSites(row.sites), (): readonly string[] => []);

/** A row's status; an unknown one counts as paused, so nothing runs with it. */
export const statusOf = (row: { readonly status: string }): OpenedSignin["status"] =>
  Option.getOrElse(decodeStatus(row.status), (): OpenedSignin["status"] => "paused");
