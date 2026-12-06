import type { PageJudgeRequest, PageVerdict } from "@comp/core/evidence-capture";
import { Effect } from "effect";
import type { PageJudge, PageJudgement } from "../contracts.ts";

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
    judge: (request: PageJudgeRequest) =>
      Effect.sync((): PageJudgement => {
        requests.push(request);

        return (
          queue.shift() ?? {
            kind: "judged",
            verdict: { verdict: "ready", reason: "The fixture judge says ready.", model: null },
          }
        );
      }),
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
