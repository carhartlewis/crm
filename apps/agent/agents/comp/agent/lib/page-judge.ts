import {
  hostInSites,
  isSignInPage,
  type PageJudgeRequest,
  type PageVerdict,
} from "@comp/core/evidence-capture";
import type { JevClient, JevQuestion, JevQuestions } from "@comp/memory/jev";

/**
 * The agent decides what a scheduled capture's page shows (ADR 0061). Fixed facts decide first:
 * a page off the sign-in's sites, or a known sign-in address, needs a sign-in. Jev reads the rest
 * (address, title, visible text and labels) and answers fixed questions with probabilities; the
 * thresholds below, not the model, turn the answers into one verdict.
 *
 * The page is untrusted: its text can say anything. Jev only picks from fixed answers, so a page
 * that tries to talk the judge round can at worst get its own capture accepted, and the stamped
 * PNG still shows what it was.
 */

/** Above this, Jev's "another account is signed in" is believed. */
export const OTHER_ACCOUNT_MIN = 0.8;

/** Below this, the target page does not show what the capture is for. */
export const SHOWS_PURPOSE_MIN = 0.3;

/** An "other" page of the site counts as the capture's page only above this. */
export const OTHER_PAGE_SHOWS_MIN = 0.6;

const PAGE_KINDS = {
  target:
    "A page of the site's own content, signed in: a dashboard, settings, a list or a report. The site works and shows its data.",
  sign_in:
    "A sign-in or login page, a single sign-on or identity provider page, or a page that says the session ended or expired.",
  verify_identity:
    "The site knows who is signed in but asks them to confirm it again first: re-enter a password, enter a 2-step code, approve a prompt on a phone, or 'Verify it's you'.",
  account_chooser: "A page that asks which account to continue with.",
  error:
    "An error page, an access-denied or no-permission page, a page that did not load, a maintenance page, or a bot check or captcha.",
  other: "Another page of the site, signed in, that is not about what the capture is for.",
} as const;

type PageKind = keyof typeof PAGE_KINDS;

function questionsFor(request: PageJudgeRequest): JevQuestions {
  const page = {
    type: "choice",
    instructions:
      "A scheduled evidence capture opened this page in a browser that should be signed in. Which kind of page is it? Judge from the address, the title, the visible text and the labels.",
    criteria: PAGE_KINDS,
  } satisfies JevQuestion;

  const otherAccount = request.account
    ? ({
        type: "boolean",
        instructions: `The capture must be signed in as ${request.account}. Does the page show that a different account is signed in? Labels such as an account button's name often say who is signed in. A page that names no account at all is not a different account.`,
        criteria: {
          true: `The page names a signed-in account, and it is not ${request.account}.`,
          false: `The page shows ${request.account} as signed in, or names no signed-in account.`,
        },
      } satisfies JevQuestion)
    : null;

  const showsPurpose =
    request.purpose || request.expect_text
      ? ({
          type: "boolean",
          instructions: `Does the page show what the capture is for: ${request.purpose ?? request.expect_text}?${
            request.expect_text
              ? ` When it was set up, the page showed the text "${request.expect_text}".`
              : ""
          }`,
          criteria: {
            true: "The page shows this information or setting, so a screenshot of it proves it.",
            false: "The page shows something else, or not enough of it to prove it.",
          },
        } satisfies JevQuestion)
      : null;

  return {
    page,
    ...(otherAccount && { other_account: otherAccount }),
    ...(showsPurpose && { shows_purpose: showsPurpose }),
  };
}

const isPageKind = (value: string): value is PageKind => Object.hasOwn(PAGE_KINDS, value);

/** Decides what the page is. Throws when Jev does not answer: the caller tries again later. */
export async function judgePage(
  request: PageJudgeRequest,
  jev: JevClient,
  signal?: AbortSignal,
): Promise<PageVerdict> {
  let host = "";

  try {
    host = new URL(request.url).hostname;
  } catch {
    host = "";
  }

  if (!host || !hostInSites(host, request.sites))
    return {
      verdict: "signed_out",
      reason: `The page left ${request.sites.join(", ")} for ${host || "no address"}, as a site does when it asks to sign in.`,
      model: null,
    };

  if (isSignInPage(request.url))
    return { verdict: "signed_out", reason: `The page asked to sign in (${host}).`, model: null };

  const response = await jev.decide(
    {
      state: {
        page: {
          address: request.url,
          title: request.title,
          visible_text: request.reading.text,
          labels: request.reading.labels,
        },
        capture: {
          for: request.purpose,
          account: request.account,
          expected_text: request.expect_text,
        },
      },
      questions: questionsFor(request),
    },
    signal,
  );

  const { answers, model } = response;
  const page = answers["page"];

  // No page answer leaves the other questions to decide.
  const kind: PageKind =
    page?.type === "choice" && isPageKind(page.choice) ? page.choice : "target";

  const probability = (id: string) => {
    const answer = answers[id];

    return answer?.type === "boolean" ? answer.probability : null;
  };

  switch (kind) {
    case "sign_in":
      return { verdict: "signed_out", reason: `${host} asked to sign in.`, model };
    case "account_chooser":
      return { verdict: "signed_out", reason: `${host} asked which account to use.`, model };
    case "verify_identity":
      return {
        verdict: "verify_identity",
        reason: `${host} asked the signed-in person to confirm who they are again.`,
        model,
      };
    case "error":
      return { verdict: "error", reason: `${host} showed an error or blocked the page.`, model };
    default:
      break;
  }

  const otherAccount = probability("other_account");

  if (request.account && otherAccount !== null && otherAccount >= OTHER_ACCOUNT_MIN)
    return {
      verdict: "wrong_account",
      reason: `${host} shows an account other than ${request.account} as signed in.`,
      model,
    };

  const shows = probability("shows_purpose");
  const minimum = kind === "other" ? OTHER_PAGE_SHOWS_MIN : SHOWS_PURPOSE_MIN;

  if (shows !== null && shows < minimum)
    return {
      verdict: "changed",
      reason: `The page no longer shows ${request.purpose ?? `"${request.expect_text}"`}. It may have changed.`,
      model,
    };

  return {
    verdict: "ready",
    reason: `Signed in to ${host}, and the page shows what the capture is for.`,
    model,
  };
}
