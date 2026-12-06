import { PageJudgeRequest } from "@comp/core/evidence-capture";
import type { JevClient } from "@comp/memory/jev";
import { Result, Schema } from "effect";
import type { AuthFn } from "eve/channels/auth";
import { judgePage } from "./page-judge.ts";

/** The principal `compProxy` gives the API itself (a request with no user headers). */
const COMP_API_PRINCIPAL = "comp-api";

/** How long Jev may take before the API is told to try again later. */
const JUDGE_TIMEOUT_MS = 20_000;

const decodeRequest = Schema.decodeUnknownResult(PageJudgeRequest);

export interface JudgeRouteDeps {
  readonly auth: AuthFn<Request>;
  /** Null when the agent has no AI Gateway credentials: every judgement waits. */
  readonly jev: JevClient | null;
}

/**
 * `POST /eve/v1/captures/judge` (ADR 0061). Only the Comp AI API calls it, with
 * `AGENT_PROXY_SECRET` and no user, for each scheduled capture. It answers a `PageVerdict`; a 503
 * means "not judged now", and the API tries again later. The reading is never kept.
 */
export async function handleJudgePage(request: Request, deps: JudgeRouteDeps): Promise<Response> {
  const auth = await deps.auth(request);

  if (!auth) return Response.json({ error: "unauthorized" }, { status: 401 });

  if (auth.principalType !== "service" || auth.principalId !== COMP_API_PRINCIPAL)
    return Response.json({ error: "forbidden" }, { status: 403 });

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "the body is not JSON" }, { status: 400 });
  }

  const decoded = decodeRequest(body);

  if (Result.isFailure(decoded))
    return Response.json({ error: "the body is not a page to judge" }, { status: 400 });

  if (!deps.jev)
    return Response.json(
      { error: "The agent has no AI Gateway credentials, so Jev can't judge pages." },
      { status: 503 },
    );

  try {
    const verdict = await judgePage(
      decoded.success,
      deps.jev,
      AbortSignal.any([request.signal, AbortSignal.timeout(JUDGE_TIMEOUT_MS)]),
    );

    return Response.json(verdict);
  } catch (cause) {
    return Response.json(
      {
        error: `Jev did not judge the page: ${cause instanceof Error ? cause.message : "no answer"}`,
      },
      { status: 503 },
    );
  }
}
