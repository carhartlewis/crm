import { type PageJudgeRequest, PageVerdict } from "@comp/core/evidence-capture";
import { Option, Result, Schema } from "effect";
import { agentRoute } from "../agent-route.ts";
import type {
  CaptureRunInput,
  CaptureRunOutcome,
  ObservedPage,
  PageJudge,
  PageJudgement,
} from "./contracts.ts";

/**
 * The agent judges what each scheduled capture's page shows (ADR 0061). The API only asks and
 * acts on the answer: a capture becomes proof only when the agent says the page is ready. The
 * reading goes to the agent and is never kept.
 */

/** How long the API waits for a verdict; the agent's own Jev limit is shorter. */
const JUDGE_TIMEOUT_MS = 30_000;

const decodeVerdict = Schema.decodeUnknownResult(PageVerdict);

/** What the agent says when it did not judge. */
const decodeRefusal = Schema.decodeUnknownOption(Schema.Struct({ error: Schema.String }));

/** The `comp` agent's judge route, called with the shared proxy secret and no user. */
export function httpPageJudge(
  agentUrl: URL,
  secret: string,
  fetchImpl: typeof fetch = fetch,
): PageJudge {
  const url = agentRoute(agentUrl, "/eve/v1/captures/judge");

  return {
    judge: async (request) => {
      let response: Response;

      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(JUDGE_TIMEOUT_MS),
        });
      } catch (cause) {
        return {
          kind: "unavailable",
          message: `The agent did not answer (${cause instanceof Error ? cause.message : "no reply"}).`,
        };
      }

      const body: unknown = await response.json().catch(() => null);

      if (!response.ok) {
        const error = Option.match(decodeRefusal(body), {
          onNone: () => `status ${response.status}`,
          onSome: (refusal) => refusal.error,
        });

        return { kind: "unavailable", message: `The agent did not judge the page: ${error}` };
      }

      const verdict = decodeVerdict(body);

      return Result.isSuccess(verdict)
        ? { kind: "judged", verdict: verdict.success }
        : { kind: "unavailable", message: "The agent's verdict did not read." };
    },
  };
}

/** Without the agent's proxy secret nothing can be judged, so every capture waits. */
export const unavailablePageJudge: PageJudge = {
  judge: async () => ({
    kind: "unavailable",
    message: "This server has no AGENT_PROXY_SECRET, so the agent can't judge pages.",
  }),
};

/** The judge's request for a page a run observed. */
export function judgeRequest(
  input: Pick<CaptureRunInput, "sites" | "account" | "purpose" | "expectText">,
  page: ObservedPage,
): PageJudgeRequest {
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
export async function judgeObserved(
  judge: PageJudge,
  input: Pick<CaptureRunInput, "sites" | "account" | "purpose" | "expectText">,
  page: ObservedPage,
  ready: Extract<CaptureRunOutcome, { ok: true }>,
): Promise<CaptureRunOutcome> {
  return outcomeOfJudgement(await judge.judge(judgeRequest(input, page)), ready);
}

/**
 * A judge for tests and dev: each call takes the next judgement (a ready verdict when none is
 * left) and records the request.
 */
export function createFixturePageJudge(judgements: readonly PageJudgement[] = []) {
  const queue = [...judgements];
  const requests: PageJudgeRequest[] = [];

  return {
    requests,
    /** The judgements still to give; a test can push more. */
    queue,
    judge: async (request: PageJudgeRequest): Promise<PageJudgement> => {
      requests.push(request);

      return (
        queue.shift() ?? {
          kind: "judged",
          verdict: { verdict: "ready", reason: "The fixture judge says ready.", model: null },
        }
      );
    },
  } satisfies PageJudge & {
    readonly requests: PageJudgeRequest[];
    readonly queue: PageJudgement[];
  };
}

/** A judgement with a verdict, for tests. */
export const judged = (
  verdict: PageVerdict["verdict"],
  reason: string = verdict,
): PageJudgement => ({
  kind: "judged",
  verdict: { verdict, reason, model: "typesafe-ai/jev" },
});
