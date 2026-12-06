import type { StepScope } from "@comp/core/auth/agent-token";
import { grantFor } from "@comp/workflows/grants";
import { isJsonObject, type JsonValue } from "@comp/workflows/json";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { Kv } from "../../platform/kv.ts";
import type { AgentTool } from "../comp-tools/agent-tool.ts";
import { CompTools } from "../comp-tools/comp-tools.ts";
import { Connections } from "../connections/connections.ts";
import { WorkflowEngine } from "./engine/workflow-engine.ts";
import { effectKv } from "./engine/kv-adapter.ts";
import { stepAppTools } from "./workflow-app-tools.ts";
import { hiddenFromWorkflows, sendsOut } from "./workflow-tools.ts";

/**
 * The step gateway (spec 5.2): `POST /api/agent/workflows/step-tool`, which step code reaches
 * through the runner's `comp` SDK with a step token. It refuses every tool outside the step's
 * grants, answers writes (and reads that send data out) in a preview with a stub (the runner
 * records them as "would do"), and replays the first answer for the same call number for 10
 * minutes, so a retried write never runs twice.
 */

/** Who calls: the step token's member, workspace and step. */
export interface StepCaller {
  readonly userId: string;
  readonly workspaceId: string;
  readonly step: StepScope;
}

/** A granted connection's tool. */
export interface AppTool {
  readonly name: string;
  readonly readOnly: boolean;
}

/**
 * The tools of the one workspace connection a grant names (spec 9.1.4, `stepAppTools`): null when
 * it is not an active workspace connection with tools. A failed call is an `isError` answer.
 */
export interface AppTools {
  readonly list: (
    caller: StepCaller,
    connectionId: string,
  ) => Effect.Effect<readonly AppTool[] | null>;
  readonly call: (
    caller: StepCaller,
    connectionId: string,
    tool: string,
    input: JsonValue,
  ) => Effect.Effect<{ readonly isError: boolean; readonly text: string }>;
}

/** What the gateway reads: the CRM's tools, the granted apps, and whether the run is live. */
export interface StepToolSourcesService {
  /** The CRM's own tools for the caller (`CompTools.toolsFor`). */
  readonly compTools: (caller: StepCaller) => readonly AgentTool[];
  readonly apps: AppTools;
  /** Whether the run still runs: a canceled or finished run's steps may call nothing. */
  readonly runLive: (runId: string, workspaceId: string) => Effect.Effect<boolean>;
}

export class StepToolSources extends Context.Service<StepToolSources, StepToolSourcesService>()(
  "@comp/api/workflows/StepToolSources",
) {
  /** `CompTools`, the workspace's connections (spec 9.1.4) and the engine. */
  static readonly layer = Layer.effect(
    StepToolSources,
    Effect.gen(function* () {
      const compTools = yield* CompTools;
      const connections = yield* Connections;
      const engine = yield* WorkflowEngine;

      return StepToolSources.of({
        compTools: (caller) =>
          compTools.toolsFor({
            userId: caller.userId,
            workspaceId: caller.workspaceId,
            origin: "workflow",
          }),
        // A grant names one workspace connection; the step opens that one (spec 9.1.4).
        apps: stepAppTools(connections),
        runLive: engine.runLive,
      });
    }),
  );
}

/** The first answer to a call is kept this long. */
export const REPLAY_SECONDS = 10 * 60;

/** How long a call waits for the same call's first answer, and how often it looks. */
const REPLAY_WAIT_MS = 30_000;
const REPLAY_POLL_MS = 500;

const Body = Schema.Struct({
  tool: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_.-]{1,128}$/)),
  connectionId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  input: Schema.Json,
  seq: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100_000 })),
});

export const decodeStepToolBody = Schema.decodeUnknownOption(Body);

export type StepToolBody = typeof Body.Type;

/** What the step-tool route answers (the runner's `StepToolResponse`). */
const Answer = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), output: Schema.Json }),
  Schema.Struct({
    ok: Schema.Literal(true),
    preview: Schema.Literal("would_do"),
    summary: Schema.optional(Schema.String),
    output: Schema.optional(Schema.Json),
  }),
  Schema.Struct({ ok: Schema.Literal(false), error: Schema.String, code: Schema.String }),
]);

export type StepToolAnswer = typeof Answer.Type;

/** A kept answer; none when the text is not one (it was written by an older release). */
const decodeKept = Schema.decodeUnknownOption(Schema.fromJsonString(Answer));

const decodeJsonText = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json));

const refuse = (code: string, error: string): StepToolAnswer => ({ ok: false, error, code });

/** A tool's text answer as JSON when it is JSON, else the text. */
const outputOf = (text: string): StepToolAnswer => ({
  ok: true,
  output: Option.getOrElse(decodeJsonText(text), () => text),
});

/** One call of one execution: a step that runs again (after a wait) counts from 1 again. */
const replayKey = (caller: StepCaller, seq: number) =>
  `workflow:step-tool:${caller.step.runId}:${caller.step.nodeKey}:${caller.step.itemIndex ?? "-"}:${caller.step.attempt ?? 0}:${seq}`;

/** One call, with no replay. */
const callOnce = Effect.fnUntraced(function* (
  sources: StepToolSourcesService,
  caller: StepCaller,
  body: StepToolBody,
) {
  if (!(yield* sources.runLive(caller.step.runId, caller.workspaceId)))
    return refuse("run_ended", "This run has ended, so its steps can't call tools.");

  if (body.connectionId === undefined) {
    // Closed to every workflow, whatever the step's grants say.
    if (hiddenFromWorkflows(body.tool))
      return refuse("not_granted", `Workflow steps may not call ${body.tool}.`);

    const tool = sources
      .compTools(caller)
      .find((entry) => entry.tool.name === `comp__${body.tool}`);

    const readOnly = tool?.tool.annotations?.readOnlyHint === true;

    if (grantFor(caller.step.grants, { tool: body.tool, readOnly }) !== "allowed")
      return refuse(
        "not_granted",
        `This step may not call ${body.tool}. Add it to the step's tools.`,
      );

    if (!tool) return refuse("unknown_tool", `Comp AI has no tool named ${body.tool}.`);

    // A preview runs without a member's approval: writes, and reads that send their input to a
    // third party (a URL, a lookup), are only recorded.
    if (caller.step.preview && (!readOnly || sendsOut(body.tool)))
      return { ok: true, preview: "would_do", summary: `Would call ${body.tool}.` } as const;

    const result = yield* tool.call(isJsonObject(body.input) ? body.input : {});
    const [content] = result.content;
    const text = content && content.type === "text" ? content.text : "";

    return result.isError ? refuse("tool_error", text || `${body.tool} failed.`) : outputOf(text);
  }

  const connectionId = body.connectionId;
  const listed = yield* sources.apps.list(caller, connectionId);
  const known = listed?.find((entry) => entry.name === body.tool);
  // A tool the app does not list counts as a write.
  const readOnly = known?.readOnly === true;
  const decision = grantFor(caller.step.grants, { tool: body.tool, connectionId, readOnly });

  if (decision === "not_granted")
    return refuse(
      "not_granted",
      `This step may not use the app ${connectionId}. Add it to the step's tools.`,
    );

  if (!listed)
    return refuse(
      "unavailable",
      `${connectionId} is not an active workspace connection. An owner or admin reconnects or resumes it on its vendor.`,
    );

  if (decision === "read_only_grant")
    return refuse(
      "not_granted",
      `This step may only read from ${connectionId}, and ${body.tool} makes changes.`,
    );

  if (!known) return refuse("unknown_tool", `${connectionId} has no tool named ${body.tool}.`);

  if (caller.step.preview && !readOnly)
    return {
      ok: true,
      preview: "would_do",
      summary: `Would call ${body.tool} in ${connectionId}.`,
    } as const;

  const result = yield* sources.apps.call(caller, connectionId, body.tool, body.input);

  return result.isError
    ? refuse("tool_error", result.text || `${body.tool} failed.`)
    : outputOf(result.text);
});

export interface StepToolService {
  /**
   * Handles one call. The same step and call number gets the first answer again; while the first
   * call still runs, the second waits for it, and gives `outcome_unknown` when it never comes.
   */
  readonly handle: (caller: StepCaller, body: StepToolBody) => Effect.Effect<StepToolAnswer>;
}

export class StepTool extends Context.Service<StepTool, StepToolService>()(
  "@comp/api/workflows/StepTool",
) {
  /** Needs `Kv` for the replay marks and `StepToolSources`. */
  static readonly layer = Layer.effect(
    StepTool,
    Effect.gen(function* () {
      const kv = effectKv(yield* Kv);
      const sources = yield* StepToolSources;

      const handle = Effect.fn("StepTool.handle")(function* (
        caller: StepCaller,
        body: StepToolBody,
      ) {
        const key = replayKey(caller, body.seq);
        const replay = Option.getOrNull(decodeKept(yield* kv.get(`${key}:answer`)));

        if (replay) return replay;

        const turn = yield* kv.increment(`${key}:lock`, REPLAY_SECONDS);

        if (turn > 1) {
          for (let waited = 0; waited < REPLAY_WAIT_MS; waited += REPLAY_POLL_MS) {
            yield* Effect.sleep(REPLAY_POLL_MS);

            const replayed = Option.getOrNull(decodeKept(yield* kv.get(`${key}:answer`)));

            if (replayed) return replayed;
          }

          return refuse("outcome_unknown", "The same call is still running.");
        }

        const failed = refuse("outcome_unknown", `${body.tool} failed while it ran.`);

        const answer: StepToolAnswer = yield* callOnce(sources, caller, body).pipe(
          Effect.catchDefect(() => Effect.succeed(failed)),
        );

        yield* kv.set(`${key}:answer`, JSON.stringify(answer), REPLAY_SECONDS);

        return answer;
      }, dieOnStoreError);

      return StepTool.of({ handle });
    }),
  );
}

/** The JSON body of a call, or none. */
export const readStepToolBody = (request: Request) =>
  // Cannot reject: a body that does not read as JSON is `null`.
  Effect.promise(() => request.json().catch(() => null)).pipe(
    Effect.map((json) => Option.getOrNull(decodeStepToolBody(json))),
  );
