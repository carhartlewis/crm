import type { JsonValue } from "@comp/workflows/json";
import type { RunnerGrant } from "@comp/workflows/runner";
import { Option, Schema } from "effect";
import { agentRoute } from "./agent-route.ts";

/**
 * The engine's side of a code step (spec 5.2): POST the step to the `workflows` agent's steps
 * route, which runs it in an eve sandbox with no model, and read what came back.
 */

/** The body of `POST {workflowsAgent}/eve/v1/steps/run`. */
export interface StepRequest {
  readonly runId: string;
  readonly nodeKey: string;
  /** Set for one item of an `each` step, so each item gets its own sandbox. */
  readonly itemIndex?: number;
  readonly preview: boolean;
  readonly code: string;
  readonly inputs: { readonly [port: string]: JsonValue };
  readonly grants: readonly RunnerGrant[];
  readonly token: string;
  readonly apiUrl: string;
}

const Wait = Schema.Struct({
  for: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  until: Schema.optional(Schema.String),
  state: Schema.optional(Schema.Json),
});

const Emit = Schema.Struct({ type: Schema.String, subjectId: Schema.String });

/** The runner's out.json (`RunnerEnvelope`), as the engine reads it. */
const Envelope = Schema.Struct({
  kind: Schema.Literals(["ok", "error", "wait", "skip"]),
  output: Schema.optional(Schema.Json),
  error: Schema.optional(Schema.String),
  code: Schema.optional(Schema.String),
  wait: Schema.optional(Wait),
  reason: Schema.optional(Schema.String),
  wouldDo: Schema.optional(Schema.Array(Schema.Json)),
  emits: Schema.optional(Schema.Array(Emit)),
  log: Schema.optional(Schema.String),
});

/** What a step's run left: its result kind and what came with it. */
export interface StepEnvelope {
  readonly kind: "ok" | "error" | "wait" | "skip";
  readonly output?: JsonValue;
  readonly error?: string;
  readonly code?: string;
  readonly wait?: typeof Wait.Type;
  readonly reason?: string;
  /** In a preview: each write the step would have made. */
  readonly wouldDo: readonly JsonValue[];
  /** Events to record when the step succeeds. */
  readonly emits: readonly (typeof Emit.Type)[];
  readonly log: string;
}

/**
 * How a step run ended, as the engine reads it:
 * - `ran`: the runner wrote an envelope (it may still say `error`).
 * - `broke`: the step code ran but left no envelope, or ran past its limit.
 * - `unreachable`: nothing ran (the agent or the sandbox did not answer). Only this is retried.
 */
export type StepReply =
  | { readonly kind: "ran"; readonly envelope: StepEnvelope; readonly log: string }
  | { readonly kind: "broke"; readonly error: string; readonly log: string }
  | { readonly kind: "unreachable"; readonly error: string };

export type RunStep = (request: StepRequest) => Promise<StepReply>;

const Reply = Schema.Union([
  Schema.Struct({
    outcome: Schema.Literal("completed"),
    output: Schema.Struct({
      envelope: Schema.NullOr(Schema.Json),
      exitCode: Schema.NullOr(Schema.Number),
      timedOut: Schema.Boolean,
      log: Schema.String,
    }),
  }),
  Schema.Struct({
    outcome: Schema.Literal("failed"),
    error: Schema.Struct({ code: Schema.String, message: Schema.String }),
  }),
  Schema.Struct({ outcome: Schema.Literal("rejected") }),
]);

const decodeReply = Schema.decodeUnknownOption(Reply);

/**
 * The marker the workflows agent's `run_step` puts in an error it throws before the step code
 * starts (the sandbox could not be made, the input could not be written): only then is a
 * `TOOL_FAILED` answer safe to try again.
 */
export const NOT_STARTED = "[step-not-started]";
const decodeEnvelope = Schema.decodeUnknownOption(Envelope);
const decodeJson = Schema.decodeUnknownOption(Schema.Json);

/** The runner's out.json, with the lists it always writes defaulted; null when it is not one. */
export function readEnvelope(value: JsonValue | null): StepEnvelope | null {
  return Option.match(decodeEnvelope(value), {
    onNone: () => null,
    onSome: ({ wouldDo, emits, log, ...rest }) => ({
      ...rest,
      wouldDo: wouldDo ?? [],
      emits: emits ?? [],
      log: log ?? "",
    }),
  });
}

/** The agent's answer to a step, as the engine reads it. */
export function stepReplyOf(status: number, body: JsonValue | null): StepReply {
  // The platform stopped the agent's function mid-call: the step may still be running in its
  // sandbox, so it is never tried again.
  if (status === 504)
    return {
      kind: "broke",
      error: "The workflows agent stopped answering while the step ran.",
      log: "",
    };

  if (status === 401 || status === 403 || status >= 500 || status === 404 || status === 429)
    return { kind: "unreachable", error: `The workflows agent answered ${status}.` };

  if (status !== 200)
    return { kind: "broke", error: `The workflows agent refused the step (${status}).`, log: "" };

  return Option.match(decodeReply(body), {
    onNone: () => ({
      kind: "unreachable",
      error: "The workflows agent sent an answer the engine cannot read.",
    }),
    onSome: (reply): StepReply => {
      if (reply.outcome === "rejected")
        return { kind: "unreachable", error: "The workflows agent did not run the step." };

      if (reply.outcome === "failed") {
        const { code, message } = reply.error;

        // `run_step` threw: unless it says it threw before the step code started, the code may
        // have run (and made its writes), so it is never tried again.
        if (code === "INVALID_INPUT" || (code === "TOOL_FAILED" && !message.includes(NOT_STARTED)))
          return {
            kind: "broke",
            error:
              code === "TOOL_FAILED"
                ? `The step stopped without a result: ${message.replace(NOT_STARTED, "").trim()}`
                : message,
            log: "",
          };

        return { kind: "unreachable", error: message.replace(NOT_STARTED, "").trim() };
      }

      const { envelope, timedOut, log } = reply.output;

      if (timedOut) return { kind: "broke", error: "The step ran past its 5-minute limit.", log };

      const read = readEnvelope(envelope);

      return read
        ? { kind: "ran", envelope: read, log: read.log || log }
        : { kind: "broke", error: "The step ended without a result.", log };
    },
  });
}

/** Calls the agent's steps route with the shared secret. */
export function httpRunStep(
  agentUrl: URL,
  secret: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 6 * 60_000,
): RunStep {
  const url = agentRoute(agentUrl, "/eve/v1/steps/run");

  return async (request) => {
    let response: Response;

    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (cause) {
      // The step may have run: never try it again.
      if (cause instanceof Error && cause.name === "TimeoutError")
        return { kind: "broke", error: "The step ran past its 5-minute limit.", log: "" };

      return {
        kind: "unreachable",
        error: cause instanceof Error ? cause.message : "The workflows agent did not answer.",
      };
    }

    const body: unknown = await response.json().catch(() => null);

    return stepReplyOf(response.status, Option.getOrNull(decodeJson(body)));
  };
}
