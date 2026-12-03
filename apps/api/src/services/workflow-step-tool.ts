import type { StepScope } from "@comp/core/auth/agent-token";
import type { Kv } from "@comp/core/kv";
import type { LocalTool } from "@comp/integrations/gateway";
import { grantFor } from "@comp/workflows/grants";
import { isJsonObject, type JsonValue } from "@comp/workflows/json";
import { Option, Schema } from "effect";
import { hiddenFromWorkflows, sendsOut } from "./workflow-tools.ts";

/**
 * The step gateway (spec 5.2): `POST /api/agent/workflows/step-tool`, which step code reaches
 * through the runner's `comp` SDK with a step token. It refuses every tool outside the step's
 * grants, answers writes (and reads that send data out) in a preview with a stub (the runner
 * records them as "would do"), and
 * replays the first answer for the same call number for 10 minutes, so a retried write never runs
 * twice.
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
 * it is not an active workspace connection with tools.
 */
export interface AppTools {
  list(caller: StepCaller, connectionId: string): Promise<readonly AppTool[] | null>;
  call(
    caller: StepCaller,
    connectionId: string,
    tool: string,
    input: JsonValue,
  ): Promise<{ readonly isError: boolean; readonly text: string }>;
}

export interface StepToolDependencies {
  readonly kv: Kv;
  /** The CRM's own tools for the caller (`CompTools.forCaller`). */
  readonly compTools: (caller: StepCaller) => readonly LocalTool[];
  readonly apps: AppTools;
  /** Whether the run still runs: a canceled or finished run's steps may call nothing. */
  readonly runLive: (runId: string, workspaceId: string) => Promise<boolean>;
  /** How long a call waits for the same call's first answer. */
  readonly replayWaitMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

/** The first answer to a call is kept this long. */
export const REPLAY_SECONDS = 10 * 60;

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

const refuse = (code: string, error: string): StepToolAnswer => ({ ok: false, error, code });

/** A tool's text answer as JSON when it is JSON, else the text. */
function outputOf(text: string): StepToolAnswer {
  try {
    const output: JsonValue = JSON.parse(text);

    return { ok: true, output };
  } catch {
    return { ok: true, output: text };
  }
}

/** One call of one execution: a step that runs again (after a wait) counts from 1 again. */
const replayKey = (caller: StepCaller, seq: number) =>
  `workflow:step-tool:${caller.step.runId}:${caller.step.nodeKey}:${caller.step.itemIndex ?? "-"}:${caller.step.attempt ?? 0}:${seq}`;

export function makeStepTool(deps: StepToolDependencies) {
  const sleep =
    deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const replayWait = deps.replayWaitMs ?? 30_000;

  /** One call, with no replay. */
  async function call(caller: StepCaller, body: StepToolBody): Promise<StepToolAnswer> {
    if (!(await deps.runLive(caller.step.runId, caller.workspaceId)))
      return refuse("run_ended", "This run has ended, so its steps can't call tools.");

    if (body.connectionId === undefined) {
      // Closed to every workflow, whatever the step's grants say.
      if (hiddenFromWorkflows(body.tool))
        return refuse("not_granted", `Workflow steps may not call ${body.tool}.`);

      const tool = deps.compTools(caller).find((entry) => entry.tool.name === `comp__${body.tool}`);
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
        return { ok: true, preview: "would_do", summary: `Would call ${body.tool}.` };

      const result = await tool.call(isJsonObject(body.input) ? body.input : {});
      const [content] = result.content;
      const text = content && content.type === "text" ? content.text : "";

      return result.isError ? refuse("tool_error", text || `${body.tool} failed.`) : outputOf(text);
    }

    const connectionId = body.connectionId;
    const listed = await deps.apps.list(caller, connectionId);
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
      };

    const result = await deps.apps.call(caller, connectionId, body.tool, body.input);

    return result.isError
      ? refuse("tool_error", result.text || `${body.tool} failed.`)
      : outputOf(result.text);
  }

  /**
   * Handles one call. The same step and call number gets the first answer again; while the first
   * call still runs, the second waits for it, and gives `outcome_unknown` when it never comes.
   */
  return async (caller: StepCaller, body: StepToolBody): Promise<StepToolAnswer> => {
    const key = replayKey(caller, body.seq);
    const kept = await deps.kv.get(`${key}:answer`);

    const replay = Option.getOrNull(decodeKept(kept));

    if (replay) return replay;

    const turn = await deps.kv.increment(`${key}:lock`, REPLAY_SECONDS);

    if (turn > 1) {
      for (let waited = 0; waited < replayWait; waited += 500) {
        // oxlint-disable-next-line no-await-in-loop -- poll for the first call's answer.
        await sleep(500);

        // oxlint-disable-next-line no-await-in-loop -- as above.
        const answer = await deps.kv.get(`${key}:answer`);

        const replayed = Option.getOrNull(decodeKept(answer));

        if (replayed) return replayed;
      }

      return refuse("outcome_unknown", "The same call is still running.");
    }

    let answer: StepToolAnswer;

    try {
      answer = await call(caller, body);
    } catch {
      answer = refuse("outcome_unknown", `${body.tool} failed while it ran.`);
    }

    await deps.kv.set(`${key}:answer`, JSON.stringify(answer), REPLAY_SECONDS);

    return answer;
  };
}

/** The JSON body of a call, or none. */
export async function readStepToolBody(request: Request) {
  return Option.getOrNull(decodeStepToolBody(await request.json().catch(() => null)));
}
