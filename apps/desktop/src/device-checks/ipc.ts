import { DEVICE_ENROLMENT_PREFIX } from "@comp/core/compliance";
import type { DeviceChecksState } from "@comp/core/desktop";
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
 * Device checks run in every packaged build, and in dev builds unless started with
 * `COMP_DEVICE_CHECKS=0`, so `turbo dev --filter=@comp/desktop` enrols the developer's computer
 * against the local API.
 */
export function deviceChecksEnabled(input: {
  readonly packaged: boolean;
  readonly flag: string | undefined;
}) {
  return input.packaged || input.flag !== "0";
}

/** What main reports when this build runs no device checks. */
export const DEVICE_CHECKS_OFF: DeviceChecksState = {
  status: "off",
  account: null,
  checkedInAt: null,
  message: "Device checks are off in this build of Comp AI (COMP_DEVICE_CHECKS=0).",
};
