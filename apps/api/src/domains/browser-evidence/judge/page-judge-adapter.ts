import { PageVerdict } from "@comp/core/evidence-capture";
import { Effect, Option, Result, Schema } from "effect";
import { agentRoute } from "../../../platform/agent-route.ts";
import type { PageJudge, PageJudgement } from "../contracts.ts";

/**
 * The HTTP adapter of `PageJudgePort` (ADR 0061, ADR 0062): one POST to the `comp` agent's judge
 * route, with the shared proxy secret and no member. Every way the call can go wrong is an
 * `unavailable` judgement, so the step waits and asks again.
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
    judge: (request) =>
      // Cannot reject: a failed fetch and an unreadable body both become a judgement.
      Effect.promise(async (signal): Promise<PageJudgement> => {
        let response: Response;

        try {
          response = await fetchImpl(url, {
            method: "POST",
            headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
            body: JSON.stringify(request),
            signal: AbortSignal.any([signal, AbortSignal.timeout(JUDGE_TIMEOUT_MS)]),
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
      }).pipe(Effect.withSpan("PageJudge.judge")),
  };
}
