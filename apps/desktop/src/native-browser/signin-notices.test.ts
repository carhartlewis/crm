import { describe, expect, test } from "bun:test";
import type { DesktopCaptureJob } from "@comp/core/api";
import { createSigninNotices, SIGNIN_NOTICE_GAP_MS, type SigninNotice } from "./signin-notices.ts";

const job: DesktopCaptureJob = {
  id: "dcj_1",
  url: "https://admin.google.com/ac/security/2sv",
  sites: ["google.com"],
  expect_text: "2-step",
  account: null,
  full_page: true,
  signin_id: "bsn_1",
  signin_label: "google.com",
};

function rig(focused = false) {
  let clock = 1_000_000;
  const shown: SigninNotice[] = [];
  let requests = 0;

  const notices = createSigninNotices({
    show: (notice) => shown.push(notice),
    windowFocused: () => focused,
    request: () => {
      requests += 1;
    },
    now: () => clock,
  });

  return {
    notices,
    shown,
    requests: () => requests,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("native sign-in notices (ADR 0061)", () => {
  test("a capture that needs a sign-in shows one native notice, again only after the gap", () => {
    const env = rig();

    env.notices.needed(job);
    env.notices.needed(job);

    expect(env.shown).toHaveLength(1);
    expect(env.shown[0]?.title).toBe("Sign in to google.com again");

    env.advance(SIGNIN_NOTICE_GAP_MS);
    env.notices.needed(job);

    expect(env.shown).toHaveLength(2);
  });

  test("a click opens the window and hands the sign-in to the page once", () => {
    const env = rig();

    env.notices.needed(job);

    expect(env.notices.take()).toBeNull();

    env.shown[0]?.onClick();

    expect(env.requests()).toBe(1);
    expect(env.notices.take()).toBe("bsn_1");
    expect(env.notices.take()).toBeNull();
  });

  test("the window in front shows its own notice, and a job without a sign-in has none", () => {
    const focused = rig(true);

    focused.notices.needed(job);

    expect(focused.shown).toEqual([]);

    const old = rig();
    const { signin_id: _, ...withoutSignin } = job;

    old.notices.needed(withoutSignin);

    expect(old.shown).toEqual([]);
  });
});
