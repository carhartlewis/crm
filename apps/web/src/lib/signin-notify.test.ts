import { describe, expect, test } from "bun:test";
import { NOTICE_GAP_MS, needsNotice, signinLostNotice } from "./signin-notify.ts";

const signin = (
  status: "active" | "needs_login" | "paused",
  owner = "user_1",
  updated = "2026-12-06T10:00:00.000Z",
) => ({
  id: "bsn_1",
  label: "Google Admin",
  owner_user_id: owner,
  status,
  sites: ["google.com"],
  updated_at: updated,
});

const NOW = Date.parse("2026-12-06T12:00:00.000Z");

describe("sign-in lost notice", () => {
  test("the owner's own sign-in turning to needs_login", () => {
    expect(
      needsNotice(
        { type: "update", value: signin("needs_login"), previousValue: signin("active") },
        "user_1",
        undefined,
        NOW,
      ),
    ).toBe(true);
    expect(
      needsNotice(
        { type: "update", value: signin("needs_login", "user_2"), previousValue: signin("active") },
        "user_1",
        undefined,
        NOW,
      ),
    ).toBe(false);
    // A row the sync loads is not a change seen while the app was open.
    expect(
      needsNotice({ type: "insert", value: signin("needs_login") }, "user_1", undefined, NOW),
    ).toBe(false);
  });

  test("a reminder for a sign-in that still needs one comes again, at most once an hour", () => {
    const reminder = {
      type: "update" as const,
      value: signin("needs_login", "user_1", "2026-12-07T10:00:00.000Z"),
      previousValue: signin("needs_login"),
    };

    expect(needsNotice(reminder, "user_1", undefined, NOW)).toBe(true);
    expect(needsNotice(reminder, "user_1", NOW - NOTICE_GAP_MS / 2, NOW)).toBe(false);
    expect(needsNotice(reminder, "user_1", NOW - NOTICE_GAP_MS, NOW)).toBe(true);
    // Nothing changed: no reminder.
    expect(
      needsNotice(
        { type: "update", value: signin("needs_login"), previousValue: signin("needs_login") },
        "user_1",
        undefined,
        NOW,
      ),
    ).toBe(false);
  });

  test("names the sign-in and its site", () => {
    expect(signinLostNotice(signin("needs_login"))).toEqual({
      title: "Sign in to Google Admin again",
      body: "Your scheduled evidence captures from google.com wait until you sign in again in Comp AI's browser. They carry on by themselves after.",
    });
  });
});
