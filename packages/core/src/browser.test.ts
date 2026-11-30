import { describe, expect, test } from "bun:test";
import { browserAction, parseBrowserCookies } from "./browser.ts";

describe("browser cookie import", () => {
  test("normalizes an export without copying unrelated credential fields", () => {
    const cookies = parseBrowserCookies([
      {
        name: "session",
        value: "secret",
        domain: ".example.com",
        expirationDate: 2000000000,
        sameSite: "no_restriction",
        storeId: "0",
      },
    ]);

    expect(cookies).toEqual([
      {
        name: "session",
        value: "secret",
        domain: ".example.com",
        path: "/",
        secure: true,
        httpOnly: false,
        expires: 2000000000,
        sameSite: "None",
      },
    ]);
  });
  test("accepts storage state but does not import local storage", () => {
    expect(
      parseBrowserCookies({
        cookies: [{ name: "a", value: "b", domain: "example.com" }],
        origins: [{ localStorage: [{ name: "secret", value: "token" }] }],
      }),
    ).toHaveLength(1);
  });
  test("rejects malformed and oversized imports", () => {
    expect(() =>
      parseBrowserCookies([{ name: "a", value: "b", domain: "https://example.com" }]),
    ).toThrow();
    expect(() =>
      parseBrowserCookies(
        Array.from({ length: 10_001 }, () => ({ name: "a", value: "b", domain: "example.com" })),
      ),
    ).toThrow();
    expect(() => parseBrowserCookies([])).toThrow();
  });
});

test("viewer navigation permits only web URLs and known commands", () => {
  expect(browserAction.safeParse({ type: "navigate", url: "file:///etc/passwd" }).success).toBe(
    false,
  );
  expect(browserAction.safeParse({ type: "navigate", url: "javascript:alert(1)" }).success).toBe(
    false,
  );
  expect(browserAction.safeParse({ type: "eval", code: "anything" }).success).toBe(false);
  expect(browserAction.safeParse({ type: "navigate", url: "https://example.com" }).success).toBe(
    true,
  );
});

test("viewer tabs are named by Chromium target id, never by a flag", () => {
  expect(
    browserAction.safeParse({ type: "tab", id: "41C00362645E879041712604359FD54A" }).success,
  ).toBe(true);
  expect(browserAction.safeParse({ type: "tab", id: "--cdp" }).success).toBe(false);
  expect(browserAction.safeParse({ type: "closeTab", id: "new" }).success).toBe(false);
});

test("the pane's size stays within a real screen", () => {
  expect(browserAction.safeParse({ type: "resize", width: 860, height: 1200 }).success).toBe(true);
  expect(browserAction.safeParse({ type: "resize", width: 10, height: 1200 }).success).toBe(false);
  expect(browserAction.safeParse({ type: "resize", width: 860.5, height: 1200 }).success).toBe(
    false,
  );
});
