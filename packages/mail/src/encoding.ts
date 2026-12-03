/** Byte and text encodings that Google's APIs and MIME use. Internal to `@comp/mail`. */

import { TextDecoder } from "node:util";

const utf8 = new TextEncoder();

export function toBytes(input: string | Uint8Array): Uint8Array {
  return input instanceof Uint8Array ? input : utf8.encode(input);
}

/** Base64url without padding, as Gmail's `raw` and PKCE use it. */
export function base64UrlEncode(input: string | Uint8Array): string {
  return Buffer.from(toBytes(input)).toString("base64url");
}

/** Decodes base64url or plain base64, with or without padding. */
export function base64UrlDecode(input: string): Uint8Array {
  return new Uint8Array(Buffer.from(input.replaceAll("+", "-").replaceAll("/", "_"), "base64url"));
}

export function base64Encode(input: Uint8Array): string {
  return Buffer.from(input).toString("base64");
}

/** Decodes bytes in a charset; unknown charsets fall back to UTF-8. Bad bytes become U+FFFD. */
export function decodeText(bytes: Uint8Array, charset = "utf-8"): string {
  try {
    return new TextDecoder(charset.trim().toLowerCase() || "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** True when every character is printable US-ASCII (space to tilde) or a tab. */
export function isPrintableAscii(value: string): boolean {
  return /^[\t\x20-\x7e]*$/.test(value);
}
