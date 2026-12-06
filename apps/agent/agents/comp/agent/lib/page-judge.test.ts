import { describe, expect, test } from "bun:test";
import type { PageJudgeRequest } from "@comp/core/evidence-capture";
import type { JevAnswer, JevClient, JevRequest } from "@comp/memory/jev";
import { judgePage } from "./page-judge.ts";

const request = (overrides: Partial<PageJudgeRequest> = {}): PageJudgeRequest => ({
  url: "https://admin.google.com/ac/security/2sv",
  title: "Admin Console – Security – Settings – Two-step verification",
  sites: ["google.com"],
  account: "lewis@example.com",
  purpose: "MFA configuration",
  expect_text: "2-step",
  reading: {
    text: "Security > 2-Step Verification\nAuthentication\nAllow users to turn on 2-Step Verification",
    labels: "Google Account: Lewis (lewis@example.com)\nMain menu",
  },
  ...overrides,
});

/** A Jev that gives fixed answers and records what it was asked. */
function fakeJev(answers: Record<string, JevAnswer>) {
  const asked: JevRequest[] = [];

  const jev: JevClient = {
    decide: async (input) => {
      asked.push(input);

      return { model: "typesafe-ai/jev", answers };
    },
  };

  return { jev, asked };
}

const page = (choice: string): JevAnswer => ({ type: "choice", choice, probability: 0.9 });

const yes = (probability: number): JevAnswer => ({ type: "boolean", probability });

describe("judgePage", () => {
  test("a signed-in console that names its account only in a label is ready", async () => {
    const { jev, asked } = fakeJev({
      page: page("target"),
      other_account: yes(0.02),
      shows_purpose: yes(0.97),
    });

    const verdict = await judgePage(request(), jev);

    expect(verdict.verdict).toBe("ready");
    expect(verdict.model).toBe("typesafe-ai/jev");
    // Jev reads the labels, where the account is.
    expect(JSON.stringify(asked[0]?.state)).toContain("lewis@example.com");
  });

  test("a page off the sign-in's sites needs a sign-in, without asking Jev", async () => {
    const { jev, asked } = fakeJev({});

    const verdict = await judgePage(request({ url: "https://login.okta.example/app" }), jev);

    expect(verdict).toMatchObject({ verdict: "signed_out", model: null });
    expect(asked).toHaveLength(0);
  });

  test("a known sign-in address needs a sign-in, without asking Jev", async () => {
    const { jev, asked } = fakeJev({});

    const verdict = await judgePage(
      request({ url: "https://accounts.google.com/v3/signin/identifier" }),
      jev,
    );

    expect(verdict.verdict).toBe("signed_out");
    expect(asked).toHaveLength(0);
  });

  test("a 'verify it's you' page asks the person to confirm who they are", async () => {
    const { jev } = fakeJev({ page: page("verify_identity") });

    expect((await judgePage(request(), jev)).verdict).toBe("verify_identity");
  });

  test("an account chooser needs a sign-in", async () => {
    const { jev } = fakeJev({ page: page("account_chooser") });

    expect((await judgePage(request(), jev)).verdict).toBe("signed_out");
  });

  test("an error page is an error, not a lost sign-in", async () => {
    const { jev } = fakeJev({ page: page("error") });

    expect((await judgePage(request(), jev)).verdict).toBe("error");
  });

  test("another signed-in account is the wrong account", async () => {
    const { jev } = fakeJev({
      page: page("target"),
      other_account: yes(0.93),
      shows_purpose: yes(0.9),
    });

    expect((await judgePage(request(), jev)).verdict).toBe("wrong_account");
  });

  test("an unsure account answer does not fail the capture", async () => {
    const { jev } = fakeJev({
      page: page("target"),
      other_account: yes(0.5),
      shows_purpose: yes(0.9),
    });

    expect((await judgePage(request(), jev)).verdict).toBe("ready");
  });

  test("the right site without what the capture is for has changed", async () => {
    const { jev } = fakeJev({
      page: page("target"),
      other_account: yes(0.01),
      shows_purpose: yes(0.1),
    });

    expect((await judgePage(request(), jev)).verdict).toBe("changed");
  });

  test("another page of the site must clearly show what the capture is for", async () => {
    const unsure = fakeJev({ page: page("other"), shows_purpose: yes(0.5) });
    const clear = fakeJev({ page: page("other"), shows_purpose: yes(0.8) });

    expect((await judgePage(request({ account: null }), unsure.jev)).verdict).toBe("changed");
    expect((await judgePage(request({ account: null }), clear.jev)).verdict).toBe("ready");
  });

  test("a step without an account is not asked about one", async () => {
    const { jev, asked } = fakeJev({ page: page("target"), shows_purpose: yes(0.9) });

    await judgePage(request({ account: null }), jev);

    expect(Object.keys(asked[0]?.questions ?? {})).toEqual(["page", "shows_purpose"]);
  });

  test("a Jev that does not answer throws, so the caller tries again later", async () => {
    const jev: JevClient = {
      decide: async () => {
        throw new Error("gateway down");
      },
    };

    await expect(judgePage(request(), jev)).rejects.toThrow("gateway down");
  });
});
