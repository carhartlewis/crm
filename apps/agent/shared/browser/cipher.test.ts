import { expect, test } from "bun:test";
import { decryptBrowserValue, encryptBrowserValue } from "./cipher.ts";

const secret = "test-browser-secret-with-at-least-32-characters";

test("browser transport data is encrypted with fresh nonces", () => {
  const plaintext = JSON.stringify({ cookies: [{ value: "sensitive-cookie" }] });
  const first = encryptBrowserValue(plaintext, secret);
  expect(first).not.toContain("sensitive-cookie");
  expect(encryptBrowserValue(plaintext, secret)).not.toBe(first);
  expect(decryptBrowserValue(first, secret)).toBe(plaintext);
});

test("rejects tampering, another key and a short key", () => {
  const encrypted = encryptBrowserValue("secret", secret);
  const bytes = Buffer.from(encrypted, "base64");
  bytes[28] = (bytes[28] ?? 0) ^ 1;
  expect(() => decryptBrowserValue(bytes.toString("base64"), secret)).toThrow();
  expect(() => decryptBrowserValue(encrypted, secret + "other")).toThrow();
  expect(() => encryptBrowserValue("secret", "short")).toThrow();
});
