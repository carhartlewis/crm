import {
  BROWSER_SIGNIN_COOKIES_MAX,
  type BrowserCookie,
  hostInSites,
  registrableDomain,
} from "@comp/core/evidence-capture";
import { Option, Schema } from "effect";

/*
 * Saving a chat browser's sign-in for scheduled captures (ADR 0058). The window asks the API for
 * a single-use code with its session and hands it to main with the chat and tab. Main reads the
 * chat partition's cookies for the code's site and sends them to the API itself, so no cookie
 * ever reaches the renderer, the agent or the window's session.
 */

/** The parts of an Electron cookie this reads (`Electron.Cookie`). */
export interface ElectronCookie {
  readonly name: string;
  readonly value: string;
  readonly domain?: string;
  readonly path?: string;
  readonly secure?: boolean;
  readonly httpOnly?: boolean;
  readonly session?: boolean;
  readonly expirationDate?: number;
  readonly sameSite?: "unspecified" | "no_restriction" | "lax" | "strict";
}

const SAME_SITE: Record<NonNullable<ElectronCookie["sameSite"]>, BrowserCookie["sameSite"]> = {
  unspecified: "Lax",
  no_restriction: "None",
  lax: "Lax",
  strict: "Strict",
};

/** An Electron cookie as a sign-in keeps it, or null when it has no domain. */
export function toBrowserCookie(cookie: ElectronCookie): BrowserCookie | null {
  if (!cookie.domain) return null;

  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    path: cookie.path || "/",
    expires:
      cookie.session || cookie.expirationDate === undefined
        ? -1
        : Math.floor(cookie.expirationDate),
    httpOnly: cookie.httpOnly ?? false,
    secure: cookie.secure ?? false,
    sameSite: SAME_SITE[cookie.sameSite ?? "unspecified"],
  };
}

/** The cookies of `site` and its subdomains, at most as many as a sign-in keeps. */
export function signinCookies(cookies: readonly ElectronCookie[], site: string): BrowserCookie[] {
  return cookies
    .flatMap((cookie) => {
      const mapped = toBrowserCookie(cookie);

      return mapped && hostInSites(mapped.domain, [site]) ? [mapped] : [];
    })
    .slice(0, BROWSER_SIGNIN_COOKIES_MAX);
}

const Code = Schema.String.check(Schema.isPattern(/^bsc1_[A-Za-z0-9_-]{43}$/));

/** A save code from the window, or a thrown error for anything else. */
export const decodeSigninCode = Schema.decodeUnknownSync(Code);

const SiteText = Schema.String.check(Schema.isPattern(/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/));

const decodeSiteText = Schema.decodeUnknownSync(SiteText);

/** The site a code was issued for, as the window passes it: a registrable domain. */
export function decodeSite(value: string) {
  const site = decodeSiteText(value);

  if (registrableDomain(site) !== site) throw new Error("Not a site");

  return site;
}

export interface SaveSigninDeps {
  /** Fetch without the window's cookies: the code is the only credential. */
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly apiUrl: string;
}

const decodeSaved = Schema.decodeUnknownOption(
  Schema.Struct({ id: Schema.String, txid: Schema.Number }),
);

const decodeRefusal = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String }));

const NOT_SAVED = "The sign-in could not be saved.";

/** The save's answer, or the API's reason in words. */
export async function sendSignin(
  deps: SaveSigninDeps,
  body: { readonly code: string; readonly url: string; readonly cookies: readonly BrowserCookie[] },
): Promise<{ readonly id: string; readonly txid: number }> {
  const response = await deps.fetch(new URL("/api/browser-signins", deps.apiUrl).href, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

  const answer: unknown = await response.json().catch(() => null);

  if (!response.ok)
    throw new Error(
      Option.match(decodeRefusal(answer), {
        onNone: () => NOT_SAVED,
        onSome: ({ message }) => message,
      }),
    );

  return Option.getOrThrowWith(decodeSaved(answer), () => new Error(NOT_SAVED));
}
