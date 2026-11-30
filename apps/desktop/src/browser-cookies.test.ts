import { createCipheriv, createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { Option } from "effect";
import {
  cookieKey,
  cookieSites,
  cookiesFromRows,
  decodeChosenSites,
  decodeCookieRow,
  decryptCookie,
  findCookieSource,
  siteOf,
  type CookieRow,
} from "./browser-cookies.ts";

const key = cookieKey("keychain-password");

function encrypt(host: string, value: string) {
  const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, " "));
  const plain = Buffer.concat([createHash("sha256").update(host).digest(), Buffer.from(value)]);

  return new Uint8Array(Buffer.concat([Buffer.from("v10"), cipher.update(plain), cipher.final()]));
}

// 2030-01-01 in Chromium's microseconds since 1601.
const in2030 = (1_893_456_000n + 11_644_473_600n) * 1_000_000n;

const row = (overrides: Partial<CookieRow> = {}): CookieRow => ({
  host_key: ".example.com",
  name: "session",
  value: "",
  encrypted_value: encrypt(".example.com", "secret"),
  path: "/",
  expires_utc: in2030,
  is_secure: 1n,
  is_httponly: 1n,
  samesite: 1n,
  has_expires: 1n,
  ...overrides,
});

test("decrypts a value and drops the host hash newer databases put in front", () => {
  expect(decryptCookie(encrypt(".example.com", "secret"), key, 24)).toBe("secret");
  expect(decryptCookie(encrypt(".example.com", "secret"), cookieKey("wrong"), 24)).toBeUndefined();
  expect(decryptCookie(new TextEncoder().encode("v11abc"), key, 24)).toBeUndefined();
});

test("rows become cookies the shared browser loads", () => {
  expect(cookiesFromRows([row()], key, 24, Date.parse("2026-11-30"))).toEqual([
    {
      name: "session",
      value: "secret",
      domain: ".example.com",
      path: "/",
      expires: 1_893_456_000,
      httpOnly: true,
      secure: true,
      sameSite: "Lax",
    },
  ]);
});

test("expired, undecryptable and malformed cookies are left out; session cookies stay", () => {
  const now = Date.parse("2026-11-30");

  const cookies = cookiesFromRows(
    [
      row({ name: "expired", expires_utc: 13_000_000_000_000_000n }),
      row({ name: "broken", encrypted_value: new Uint8Array([1, 2, 3]) }),
      row({ name: "bad-domain", host_key: "https://example.com" }),
      row({ name: "session-only", has_expires: 0n, expires_utc: 0n }),
    ],
    key,
    24,
    now,
  );

  expect(cookies.map((cookie) => [cookie.name, cookie.expires])).toEqual([["session-only", -1]]);
});

test("a row that isn't Chromium's shape is skipped", () => {
  expect(Option.isNone(decodeCookieRow({ host_key: ".example.com" }))).toBe(true);
  expect(Option.isSome(decodeCookieRow(row()))).toBe(true);
});

test("picks the browser whose cookies changed last, in its last used profile", () => {
  const support = "/Support";

  const files = new Map<string, { text?: string; modified?: number }>([
    ["/Support/Google/Chrome/Local State", { text: '{"profile":{"last_used":"Profile 2"}}' }],
    ["/Support/Google/Chrome/Profile 2/Cookies", { modified: 200 }],
    ["/Support/Arc/User Data/Default/Cookies", { modified: 100 }],
  ]);

  const source = findCookieSource(support, {
    readText: (path) => files.get(path)?.text,
    modifiedAt: (path) => files.get(path)?.modified,
  });

  expect(source?.browser.name).toBe("Chrome");
  expect(source?.path).toBe("/Support/Google/Chrome/Profile 2/Cookies");
});

test("cookies group by site, and an import takes only the chosen sites", () => {
  expect(siteOf(".mail.google.com")).toBe("google.com");
  expect(siteOf("www.bbc.co.uk")).toBe("bbc.co.uk");
  expect(
    cookieSites([
      { host_key: ".google.com" },
      { host_key: "mail.google.com" },
      { host_key: "a.io" },
    ]),
  ).toEqual([
    { site: "google.com", count: 2 },
    { site: "a.io", count: 1 },
  ]);

  const rows = [
    row(),
    row({ host_key: ".other.com", encrypted_value: encrypt(".other.com", "x") }),
  ];

  expect(
    cookiesFromRows(rows, key, 24, Date.parse("2026-11-30"), new Set(["other.com"])).map(
      (cookie) => cookie.domain,
    ),
  ).toEqual([".other.com"]);
  expect(() => decodeChosenSites(["example.com", "--flag value"])).toThrow();
  expect(decodeChosenSites(null)).toBeNull();
});
