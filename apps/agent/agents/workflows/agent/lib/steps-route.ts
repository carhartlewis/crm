import type { AuthFn } from "eve/channels/auth";
import type { InvokeToolFn } from "eve/channels";
import { stepKeyFields, stepSessionKey } from "./run-step.ts";

/** The tool that runs a code step; `invokeTool` calls it with no model and no turn. */
export const RUN_STEP_TOOL = "run_step";

/** The principal `crmProxy` gives the API itself (a request with no user headers). */
export const CRM_API_PRINCIPAL = "crm-api";

export interface StepsRouteDeps {
  readonly auth: AuthFn<Request>;
  readonly invokeTool: InvokeToolFn;
  /** The clock, in epoch milliseconds; tests pass their own. */
  readonly now?: () => number;
}

/**
 * `POST /eve/v1/steps/run` (spec 5.2). Only the CRM API calls it, with `AGENT_PROXY_SECRET` and
 * no user: step code runs with the run's token, never as a member. Each run and step (and each
 * item of an `each` step) gets its own keyed session and sandbox, so parallel branches cannot see
 * each other's files, and a retry of the same step reuses its sandbox. The answer is eve's outcome: `completed` with the runner's
 * output, `failed` with the error, or `rejected` with the reason.
 */
export async function handleRunStep(request: Request, deps: StepsRouteDeps): Promise<Response> {
  // The step's limit counts from here, so the whole call ends before the platform stops the
  // function (`CALL_BUDGET_MS` in run-step.ts).
  const receivedAt = (deps.now ?? Date.now)();
  const auth = await deps.auth(request);

  if (!auth) return Response.json({ error: "unauthorized" }, { status: 401 });

  if (auth.principalType !== "service" || auth.principalId !== CRM_API_PRINCIPAL) {
    return Response.json({ error: "forbidden" }, { status: 403 });
  }

  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "the body is not JSON" }, { status: 400 });
  }

  // Loose: the tool's own schema checks the rest of the body.
  const fields = stepKeyFields.loose().safeParse(body);

  if (!fields.success) {
    return Response.json(
      { error: "runId and nodeKey (letters, digits, _ and -) are required; itemIndex is optional" },
      { status: 400 },
    );
  }

  const key = stepSessionKey(fields.data);

  // The route's arrival time replaces any `receivedAt` the caller sent.
  const input = { ...fields.data, receivedAt };

  const result = await deps.invokeTool(RUN_STEP_TOOL, input, {
    auth,
    key,
    signal: request.signal,
  });

  switch (result.outcome) {
    case "completed":
      return Response.json({ outcome: "completed", output: result.output });
    case "failed":
      return Response.json({ outcome: "failed", error: result.error });
    case "rejected":
      return Response.json({ outcome: "rejected", reason: result.reason });
  }
}
