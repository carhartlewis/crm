import type { AgentDevice } from "./devices.ts";
import type { DeviceRow } from "./device-rows-pg.ts";
import {
  DEVICE_TOKEN_GRACE_DAYS,
  DEVICE_TOKEN_ROTATE_DAYS,
  hashSecret,
  newDeviceToken,
  type RandomBytes,
} from "./tokens.ts";

/** When a device's token is replaced, and how long the replaced one still works (spec 9.6). */

const DAY_MS = 86_400_000;

/** A new token for a device, and the columns that store it. */
export function issueToken(random: RandomBytes, now: Date) {
  const token = newDeviceToken(random);

  return { token, tokenHash: hashSecret(token), tokenIssuedAt: now };
}

/**
 * The new token a check-in hands out, if any, and the columns that store it. A token older
 * than its rotation age is replaced, and the old one keeps a grace period. A check-in that
 * still comes with the replaced token never got the answer that carried the new one (a lost
 * response, or a retried run answered from storage): it gets another new token, and the token
 * it holds keeps working for a fresh grace period, so a lost response never locks it out.
 */
export function rotation(
  row: Pick<DeviceRow, "tokenHash" | "tokenIssuedAt" | "previousTokenHash">,
  device: AgentDevice,
  now: Date,
  random: RandomBytes,
) {
  const grace = new Date(now.getTime() + DEVICE_TOKEN_GRACE_DAYS * DAY_MS);

  if (device.viaPreviousToken && row.previousTokenHash !== null) {
    const issued = issueToken(random, now);

    return {
      token: issued.token,
      columns: {
        tokenHash: issued.tokenHash,
        tokenIssuedAt: issued.tokenIssuedAt,
        previousTokenExpiresAt: grace,
      },
    };
  }

  const due =
    row.tokenHash !== null &&
    (row.tokenIssuedAt === null ||
      now.getTime() - row.tokenIssuedAt.getTime() >= DEVICE_TOKEN_ROTATE_DAYS * DAY_MS);

  if (!due) return null;

  const issued = issueToken(random, now);

  return {
    token: issued.token,
    columns: {
      tokenHash: issued.tokenHash,
      tokenIssuedAt: issued.tokenIssuedAt,
      previousTokenHash: row.tokenHash,
      previousTokenExpiresAt: grace,
    },
  };
}
