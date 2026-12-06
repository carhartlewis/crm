import { DEVICE_ENROLMENT_PREFIX, DEVICE_ENROLMENT_TTL_SECONDS } from "@comp/core/compliance";
import type { Kv } from "@comp/core/kv";
import { Option, Schema } from "effect";
import {
  challengeOf,
  cryptoRandom,
  hashSecret,
  newEnrolmentCode,
  type RandomBytes,
  sameSecret,
} from "./tokens.ts";

/**
 * Enrolment codes in KV (spec 9.6, 12): stored by their hash for `DEVICE_ENROLMENT_TTL_SECONDS`
 * and taken atomically, so a code works once, and only with the PKCE verifier of its challenge.
 */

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
