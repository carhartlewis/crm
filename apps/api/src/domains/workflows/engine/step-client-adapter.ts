import { Effect, Option, Schema } from "effect";
import { agentRoute } from "../../../platform/agent-route.ts";
import { type RunStep, type StepReply, stepReplyOf } from "./step-client.ts";

/** The HTTP adapter of `StepRunner`: one POST to the `workflows` agent's steps route. */

const decodeJson = Schema.decodeUnknownOption(Schema.Json);

/** How a call that never got an answer ended. */
function noAnswer(cause: unknown): StepReply {
  // The step may have run: never try it again.
  if (cause instanceof Error && cause.name === "TimeoutError")
    return { kind: "broke", error: "The step ran past its 5-minute limit.", log: "" };

  return {
    kind: "unreachable",
    error: cause instanceof Error ? cause.message : "The workflows agent did not answer.",
  };
}

/** Calls the agent's steps route with the shared secret. */
export function httpRunStep(
  agentUrl: URL,
  secret: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 6 * 60_000,
): RunStep {
  const url = agentRoute(agentUrl, "/eve/v1/steps/run");

  return (request) =>
    // Cannot reject: a failed fetch and an unreadable body both become a `StepReply`.
    Effect.promise(async (): Promise<StepReply> => {
      let response: Response;

      try {
        response = await fetchImpl(url, {
          method: "POST",
          headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (cause) {
        return noAnswer(cause);
      }

      const body: unknown = await response.json().catch(() => null);

      return stepReplyOf(response.status, Option.getOrNull(decodeJson(body)));
    }).pipe(Effect.withSpan("StepRunner.run"));
}
