import { DEVICE_ENROLMENT_PREFIX } from "@comp/core/compliance";
import { Schema } from "effect";
import type { DeviceAccount } from "./shared/types.ts";

/*
 * What the window may send main about device checks (ADR 0056), checked before use. IPC
 * arguments are whatever the sender passed; these decoders are the boundary.
 */

const Id = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/));

const Account = Schema.NullOr(Schema.Struct({ userId: Id, workspaceId: Id }));

/** An S256 PKCE challenge: 43 base64url characters. */
const Challenge = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{43}$/));

/** A one-time enrolment code: `de1_` and base64url. */
const Code = Schema.String.check(
  Schema.isPattern(new RegExp(`^${DEVICE_ENROLMENT_PREFIX}_[A-Za-z0-9_-]{16,200}$`)),
);

const decodeAccountSync = Schema.decodeUnknownSync(Account);

/** The signed-in member and workspace, or null; anything else throws. Extra fields are dropped. */
export function decodeAccount(
  value: Parameters<typeof decodeAccountSync>[0],
): DeviceAccount | null {
  const account = decodeAccountSync(value);

  return account ? { userId: account.userId, workspaceId: account.workspaceId } : null;
}

export const decodeChallenge = Schema.decodeUnknownSync(Challenge);

export const decodeCode = Schema.decodeUnknownSync(Code);

/**
 * Device checks run in a packaged app, or in a dev build started with `COMP_DEVICE_CHECKS=1`, so
 * a developer's machine never reports to a workspace by accident.
 */
export function deviceChecksEnabled(input: {
  readonly packaged: boolean;
  readonly flag: string | undefined;
}) {
  return input.packaged || input.flag === "1";
}
