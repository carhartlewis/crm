import {
  DEVICE_ENROLMENT_PREFIX,
  DEVICE_ENROLMENT_TTL_SECONDS,
  DEVICE_TOKEN_PREFIX,
} from "@comp/core/compliance";
import type { Kv } from "@comp/core/kv";
import { Option, Schema } from "effect";

/**
 * The device agent's credentials (spec 9.6, 12). A token is 32 random bytes behind `da1_`; the
 * API keeps only its SHA-256 (`device.token_hash`). An enrolment code is 32 random bytes behind
 * `de1_`, stored by its hash in KV for `DEVICE_ENROLMENT_TTL_SECONDS` and taken atomically, so
 * it works once, and only with the PKCE verifier of the challenge it was issued for.
 */

/** A check-in with a token older than this gets a new one. */
export const DEVICE_TOKEN_ROTATE_DAYS = 30;

/** How long the token a rotation replaced still works: a lost response must not lock out. */
export const DEVICE_TOKEN_GRACE_DAYS = 7;

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

export type RandomBytes = (bytes: Uint8Array) => Uint8Array;

export const cryptoRandom: RandomBytes = (bytes) => crypto.getRandomValues(bytes);

const secret = (prefix: string, random: RandomBytes) =>
  `${prefix}_${base64url(random(new Uint8Array(32)))}`;

export const newDeviceToken = (random: RandomBytes = cryptoRandom) =>
  secret(DEVICE_TOKEN_PREFIX, random);

export const newEnrolmentCode = (random: RandomBytes = cryptoRandom) =>
  secret(DEVICE_ENROLMENT_PREFIX, random);

/** Lowercase hex SHA-256: how a token or code is stored. */
export function hashSecret(value: string) {
  return new Bun.CryptoHasher("sha256").update(value).digest("hex");
}

/** The S256 PKCE challenge of a verifier: base64url SHA-256 without padding. */
export function challengeOf(verifier: string) {
  return base64url(new Bun.CryptoHasher("sha256").update(verifier).digest());
}

/** Compares two strings in time that does not depend on where they differ. */
export function sameSecret(a: string, b: string) {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;

  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }

  return diff === 0;
}

/** The token of an `Authorization: Bearer da1_…` header, or null. */
export function bearerToken(header: string | undefined) {
  const match = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? "");
  const token = match?.[1];

  return token?.startsWith(`${DEVICE_TOKEN_PREFIX}_`) && token.length <= 200 ? token : null;
}

/** What an enrolment code stands for: one member's person in one workspace, and a challenge. */
const Enrolment = Schema.Struct({
  workspaceId: Schema.String,
  personId: Schema.String,
  userId: Schema.String,
  challenge: Schema.String,
});

export type Enrolment = typeof Enrolment.Type;

const decodeEnrolment = Schema.decodeUnknownOption(Schema.fromJsonString(Enrolment));

const enrolmentKey = (code: string) => `device:enrolment:${hashSecret(code)}`;

/** The enrolment codes in KV. */
export function enrolmentCodes(kv: Kv, random: RandomBytes = cryptoRandom) {
  return {
    /** A new single-use code for an enrolment. */
    issue: async (enrolment: Enrolment) => {
      const code = newEnrolmentCode(random);

      await kv.set(enrolmentKey(code), JSON.stringify(enrolment), DEVICE_ENROLMENT_TTL_SECONDS);

      return code;
    },
    /**
     * Takes a code once: its enrolment when the verifier matches its challenge, else null. A
     * wrong verifier spends the code too, so a guess never gets a second try.
     */
    redeem: async (code: string, verifier: string) => {
      if (!code.startsWith(`${DEVICE_ENROLMENT_PREFIX}_`)) return null;

      const stored = await kv.take(enrolmentKey(code));

      if (stored === null) return null;

      const enrolment = Option.getOrNull(decodeEnrolment(stored));

      if (enrolment === null || !sameSecret(challengeOf(verifier), enrolment.challenge)) {
        return null;
      }

      return enrolment;
    },
  };
}
