import { Option, Schema } from "effect";

/**
 * The agent judges what a scheduled capture's page shows (ADR 0061). The capturer (Comp AI's
 * browser runner or the member's desktop app) reads the page; the API sends that reading to the
 * agent's judge route and acts on the verdict. Nothing keeps the reading: only the capture's PNG,
 * facts and hash are stored.
 */

/** The most visible text a reading carries. */
export const PAGE_TEXT_MAX = 8000;

/** The most label text (`aria-label`, `title`, `alt`) a reading carries. */
export const PAGE_LABELS_MAX = 2000;

/**
 * What a capturer read from the page for the judge: its visible text, and the labels that only
 * assistive technology reads. A console often names the signed-in account only in a label, such
 * as Google's account button, so the visible text alone can't show who is signed in.
 */
export const PageReading = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(PAGE_TEXT_MAX)),
  labels: Schema.String.check(Schema.isMaxLength(PAGE_LABELS_MAX)),
});

export type PageReading = typeof PageReading.Type;

/**
 * The page script that makes a reading, as an expression that evaluates to its JSON text. It
 * runs in the page, in the runner's sandbox or the desktop app's hidden window.
 */
export const READ_PAGE_SCRIPT = `(() => {
  const text = document.body ? document.body.innerText : "";
  const seen = new Set();
  const labels = [];
  for (const element of document.querySelectorAll("[aria-label], [title], img[alt]")) {
    for (const name of ["aria-label", "title", "alt"]) {
      const value = (element.getAttribute(name) || "").replace(/\\s+/g, " ").trim();
      if (value && !seen.has(value)) {
        seen.add(value);
        labels.push(value);
      }
    }
  }
  return JSON.stringify({
    text: text.slice(0, ${PAGE_TEXT_MAX}),
    labels: labels.join("\\n").slice(0, ${PAGE_LABELS_MAX}),
  });
})()`;

const decodeReadingJson = Schema.decodeUnknownOption(Schema.fromJsonString(PageReading));

/** A reading from the script's JSON text; an empty reading when it is not one. */
export function pageReadingOf(json: string): PageReading {
  return Option.getOrElse(decodeReadingJson(json), () => ({ text: "", labels: "" }));
}

/** What the agent's judge reads: where the page is, what the capture is for, and the reading. */
export const PageJudgeRequest = Schema.Struct({
  url: Schema.String.check(Schema.isMaxLength(4096)),
  title: Schema.String.check(Schema.isMaxLength(500)),
  /** The sign-in's sites: a page off them is not the capture's page. */
  sites: Schema.Array(Schema.String),
  /** The account the capture must be signed in as, when the step names one. */
  account: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200))),
  /** What the page must show: the step's proof summary. */
  purpose: Schema.NullOr(Schema.String.check(Schema.isMaxLength(500))),
  /** Text the step expects on the page, a hint from when the capture was set up. */
  expect_text: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200))),
  reading: PageReading,
});

export type PageJudgeRequest = typeof PageJudgeRequest.Type;

/**
 * What the page is:
 *
 * - `ready`: the capture's page, signed in. The capture becomes proof.
 * - `signed_out`: a sign-in page, an account chooser, or a page off the sign-in's sites.
 * - `verify_identity`: the site asks the signed-in person to confirm who they are again.
 * - `wrong_account`: someone other than the step's account is signed in.
 * - `changed`: the site, signed in, but not a page that shows what the capture is for.
 * - `error`: an error, access-denied or bot-check page.
 */
export const PAGE_VERDICTS = [
  "ready",
  "signed_out",
  "verify_identity",
  "wrong_account",
  "changed",
  "error",
] as const;

export type PageVerdictKind = (typeof PAGE_VERDICTS)[number];

export const PageVerdict = Schema.Struct({
  verdict: Schema.Literals(PAGE_VERDICTS),
  /** Why, in words a member reads in the step's log. */
  reason: Schema.String.check(Schema.isMaxLength(500)),
  /** The model that judged, or null when a fixed rule decided. */
  model: Schema.NullOr(Schema.String),
});

export type PageVerdict = typeof PageVerdict.Type;

/** The verdicts that mean a person must sign in again. */
export function needsSignin(verdict: PageVerdictKind) {
  return verdict === "signed_out" || verdict === "verify_identity" || verdict === "wrong_account";
}
