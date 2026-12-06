import type { PageJudgeRequest } from "@comp/core/evidence-capture";
import { Effect } from "effect";
import type {
  CaptureRunInput,
  CaptureRunOutcome,
  ObservedPage,
  PageJudge,
  PageJudgement,
} from "../contracts.ts";

/**
 * The agent judges what each scheduled capture's page shows (ADR 0061). The API only asks and
 * acts on the answer: a capture becomes proof only when the agent says the page is ready. The
 * reading goes to the agent and is never kept. `page-judge-port.ts` is the service,
 * `page-judge-adapter.ts` the HTTP call to the agent.
 */

/** What the judge needs to know about the step: where the page may be and what it is for. */
export type JudgeInput = Pick<CaptureRunInput, "sites" | "account" | "purpose" | "expectText">;

/** Without the agent's proxy secret nothing can be judged, so every capture waits. */
export const unavailablePageJudge: PageJudge = {
  judge: () =>
    Effect.succeed({
      kind: "unavailable",
      message: "This server has no AGENT_PROXY_SECRET, so the agent can't judge pages.",
    }),
};

/** The judge's request for a page a run observed. */
export function judgeRequest(input: JudgeInput, page: ObservedPage): PageJudgeRequest {
  return {
    url: page.url.slice(0, 4096),
    title: page.title.slice(0, 500),
    sites: [...input.sites],
    account: input.account ? input.account.slice(0, 200) : null,
    purpose: input.purpose ? input.purpose.slice(0, 500) : null,
    expect_text: input.expectText ? input.expectText.slice(0, 200) : null,
    reading: page.reading,
  };
}

/** A run's outcome from the agent's judgement. */
export function outcomeOfJudgement(
  judgement: PageJudgement,
  ready: Extract<CaptureRunOutcome, { ok: true }>,
): CaptureRunOutcome {
  if (judgement.kind === "unavailable")
    return { ok: false, failure: "judge_unavailable", message: judgement.message };

  const { verdict, reason } = judgement.verdict;

  switch (verdict) {
    case "ready":
      return ready;
    case "signed_out":
    case "verify_identity":
    case "wrong_account":
      return { ok: false, failure: "signin_lost", message: reason, verdict };
    case "changed":
      return { ok: false, failure: "recipe_stale", message: reason, verdict };
    case "error":
      return { ok: false, failure: "page_failed", message: reason, verdict };
  }
}

/** Asks the agent about a page a run observed, and gives the run's outcome. */
export const judgeObserved = Effect.fnUntraced(function* (
  judge: PageJudge,
  input: JudgeInput,
  page: ObservedPage,
  ready: Extract<CaptureRunOutcome, { ok: true }>,
) {
  return outcomeOfJudgement(yield* judge.judge(judgeRequest(input, page)), ready);
});
