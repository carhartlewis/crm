import { createDecipheriv, pbkdf2Sync } from "node:crypto";
import { join } from "node:path";
import { parseBrowserCookies } from "@comp/core/browser";
import { Option, Schema } from "effect";

/** A Chromium browser on macOS: its profile folder and the Keychain item its cookie key is in. */
export interface CookieBrowser {
  readonly name: string;
  readonly folder: string;
  readonly keychain: string;
  /** The app bundle, whose own icon the import dialog shows. */
  readonly app: string;
}

export const COOKIE_BROWSERS: readonly CookieBrowser[] = [
  {
    name: "Chrome",
    folder: "Google/Chrome",
    keychain: "Chrome Safe Storage",
    app: "/Applications/Google Chrome.app",
  },
  {
    name: "Arc",
    folder: "Arc/User Data",
    keychain: "Arc Safe Storage",
    app: "/Applications/Arc.app",
  },
  {
    name: "Brave",
    folder: "BraveSoftware/Brave-Browser",
    keychain: "Brave Safe Storage",
    app: "/Applications/Brave Browser.app",
  },
  {
    name: "Edge",
    folder: "Microsoft Edge",
    keychain: "Microsoft Edge Safe Storage",
    app: "/Applications/Microsoft Edge.app",
  },
  {
    name: "Vivaldi",
    folder: "Vivaldi",
    keychain: "Vivaldi Safe Storage",
    app: "/Applications/Vivaldi.app",
  },
  {
    name: "Chromium",
    folder: "Chromium",
    keychain: "Chromium Safe Storage",
    app: "/Applications/Chromium.app",
  },
];

// Second-level labels under a country code that a site registers below, as in example.co.uk.
const SHARED_SECOND_LEVEL = /^(?:co|com|net|org|gov|ac|edu|ne|or)\.[a-z]{2}$/;

/** The site a cookie's host belongs to: `.mail.google.com` is google.com. */
export function siteOf(host: string) {
  const labels = host.replace(/^\./, "").toLowerCase().split(".");
  const lastTwo = labels.slice(-2).join(".");

  return SHARED_SECOND_LEVEL.test(lastTwo) ? labels.slice(-3).join(".") : lastTwo;
}

/** The sites in a cookie database and how many cookies each has, most first. */
export function cookieSites(rows: readonly Pick<CookieRow, "host_key">[]) {
  const counts = new Map<string, number>();

  for (const row of rows) {
    const site = siteOf(row.host_key);

    if (site) counts.set(site, (counts.get(site) ?? 0) + 1);
  }

  return [...counts]
    .map(([site, count]) => ({ site, count }))
    .toSorted((a, b) => b.count - a.count || a.site.localeCompare(b.site));
}

export interface CookieSource {
  readonly browser: CookieBrowser;
  readonly path: string;
}

/** What reading the file system needs, injected so tests use plain data. */
export interface CookieFiles {
  readText(path: string): string | undefined;
  modifiedAt(path: string): number | undefined;
}

const decodeLocalState = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      profile: Schema.optional(
        Schema.Struct({
          last_used: Schema.optional(Schema.String.check(Schema.isPattern(/^[\w -]{1,64}$/))),
        }),
      ),
    }),
  ),
);

/**
 * The browser the person uses most: of the installed ones, the one whose cookies changed last,
 * in its last used profile.
 */
export function findCookieSource(support: string, files: CookieFiles): CookieSource | undefined {
  const found = COOKIE_BROWSERS.flatMap((browser) => {
    const root = join(support, browser.folder);

    // A missing or damaged Local State still has a Default profile.
    const profile = Option.match(
      decodeLocalState(files.readText(join(root, "Local State")) ?? ""),
      {
        onNone: () => "Default",
        onSome: (state) => state.profile?.last_used ?? "Default",
      },
    );

    const path = join(root, profile, "Cookies");
    const modified = files.modifiedAt(path);

    return modified === undefined ? [] : [{ browser, path, modified }];
  });

  const latest = found.toSorted((a, b) => b.modified - a.modified)[0];

  return latest && { browser: latest.browser, path: latest.path };
}

/** Chromium's macOS cookie key: PBKDF2 over the Keychain password with its fixed salt. */
export function cookieKey(password: string) {
  return pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
}

const Integer = Schema.Union([Schema.Number, Schema.BigInt]);

/** One row of Chromium's `cookies` table, as stored. */
export const CookieRow = Schema.Struct({
  host_key: Schema.String,
  name: Schema.String,
  value: Schema.String,
  encrypted_value: Schema.Uint8Array,
  path: Schema.String,
  expires_utc: Integer,
  is_secure: Integer,
  is_httponly: Integer,
  samesite: Integer,
  has_expires: Integer,
});

export type CookieRow = typeof CookieRow.Type;

/** Rows read from the database; a row that doesn't match is skipped. */
export const decodeCookieRow = Schema.decodeUnknownOption(CookieRow);

/**
 * Decrypts a `v10` value (AES-128-CBC, an IV of spaces). From database version 24 the plain
 * text starts with a 32-byte hash of the host, which is not part of the value.
 */
export function decryptCookie(encrypted: Uint8Array, key: Buffer, version: number) {
  const bytes = Buffer.from(encrypted);

  if (bytes.subarray(0, 3).toString() !== "v10") return undefined;

  try {
    const decipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, " "));
    const plain = Buffer.concat([decipher.update(bytes.subarray(3)), decipher.final()]);

    return (version >= 24 ? plain.subarray(32) : plain).toString("utf8");
  } catch {
    return undefined;
  }
}

// Chromium counts microseconds from 1601-01-01.
const CHROMIUM_EPOCH_OFFSET = 11_644_473_600;

function sameSite(value: number) {
  switch (value) {
    case 0:
      return "None";
    case 1:
      return "Lax";
    case 2:
      return "Strict";
    default:
      return undefined;
  }
}

/**
 * The rows as cookies the shared browser can load: decrypted, unexpired and valid. Rows that
 * fail any check are left out rather than failing the whole import.
 */
export function cookiesFromRows(
  rows: readonly CookieRow[],
  key: Buffer,
  version: number,
  now: number,
  sites?: ReadonlySet<string>,
) {
  const cookies = rows.flatMap((row) => {
    if (sites && !sites.has(siteOf(row.host_key))) return [];

    const value = row.value || decryptCookie(row.encrypted_value, key, version);
    const expiresUtc = Number(row.expires_utc);

    const expires =
      Number(row.has_expires) && expiresUtc > 0
        ? Math.floor(expiresUtc / 1_000_000) - CHROMIUM_EPOCH_OFFSET
        : -1;

    if (value === undefined || (expires !== -1 && expires * 1000 <= now)) return [];

    try {
      return parseBrowserCookies([
        {
          name: row.name,
          value,
          domain: row.host_key,
          path: row.path || "/",
          expires,
          httpOnly: Boolean(Number(row.is_httponly)),
          secure: Boolean(Number(row.is_secure)),
          sameSite: sameSite(Number(row.samesite)),
        },
      ]);
    } catch {
      return [];
    }
  });

  // Newest last wins in the browser; cap at what one import carries.
  return cookies.slice(-10_000);
}

/** The sites the renderer chose to import, parsed where they cross from it; null is every site. */
export const decodeChosenSites = Schema.decodeUnknownSync(
  Schema.NullOr(
    Schema.Array(Schema.String.check(Schema.isPattern(/^[a-z0-9.-]{1,253}$/))).check(
      Schema.isMaxLength(10_000),
    ),
  ),
);
