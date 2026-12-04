import { describe, expect, test } from "bun:test";
import { isNewLoss, signinLostNotice } from "./signin-notify.ts";

const signin = (status: "active" | "needs_login" | "paused", owner = "user_1") => ({
  id: "bsn_1",
  label: "Google Admin",
  owner_user_id: owner,
  status,
  sites: ["google.com"],
});

describe("sign-in lost notice", () => {
  test("only the owner's own sign-in turning to needs_login", () => {
    expect(
      isNewLoss(
        { type: "update", value: signin("needs_login"), previousValue: signin("active") },
        "user_1",
      ),
    ).toBe(true);
    expect(
      isNewLoss(
        { type: "update", value: signin("needs_login", "user_2"), previousValue: signin("active") },
        "user_1",
      ),
    ).toBe(false);
    expect(
      isNewLoss(
        { type: "update", value: signin("needs_login"), previousValue: signin("needs_login") },
        "user_1",
      ),
    ).toBe(false);
    // A row the sync loads is not a change seen while the app was open.
    expect(isNewLoss({ type: "insert", value: signin("needs_login") }, "user_1")).toBe(false);
  });

  test("names the sign-in and its site", () => {
    expect(signinLostNotice(signin("needs_login"))).toEqual({
      title: "Sign in to Google Admin again",
      body: "Your scheduled evidence captures from google.com wait until you sign in again in Comp AI's browser.",
    });
  });
});
