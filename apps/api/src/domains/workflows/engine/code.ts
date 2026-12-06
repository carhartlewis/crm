import type { WorkflowNode } from "@comp/workflows/definition";
import { runnerGrants } from "@comp/workflows/grants";
import type { JsonObject } from "@comp/workflows/json";
import { LIMITS } from "@comp/workflows/model";
import { Clock, Effect } from "effect";
import { stepGrants } from "../workflow-tools.ts";
import { type StepPatch, type StepRow, WorkflowStore } from "../workflow-store.ts";
import { engineKv, nowDate, withInfraRetries } from "./context.ts";
import { COMPUTE_MARK_SECONDS, computeKey, MIN_WAIT_MS } from "./keys.ts";
import { EngineJobs, StepAccess } from "./ports.ts";
import {
  emitRefusal,
  errorText,
  inputsFor,
  lastExecutionMs,
  resumeAtOf,
  stepRequest,
} from "./rules.ts";
import { type StepEnvelope, StepRunner } from "./step-client.ts";
import type { PassContext } from "./types.ts";

/** Code steps (spec 5.2): one execution in eve, its emits, and its compute. */

/** The step token for one execution (spec 5.2). */
const tokenFor = Effect.fnUntraced(function* (
  context: PassContext,
  node: WorkflowNode,
  itemIndex: number | null,
  attempt: number,
) {
  const access = yield* StepAccess;

  return yield* access.mintToken(
    {
      userId: context.run.actsAs ?? "",
      workspaceId: context.run.workspaceId,
      origin: "workflow",
      step: {
        runId: context.run.id,
        nodeKey: node.key,
        itemIndex,
        attempt,
        grants: stepGrants(node.tools),
        preview: context.preview,
      },
    },
    yield* Clock.currentTimeMillis,
    LIMITS.stepTokenMs,
  );
});

/** Records the step's emits that its workflow may emit; a log line for each one it dropped. */
const recordEmits = Effect.fnUntraced(function* (context: PassContext, envelope: StepEnvelope) {
  if (context.preview) return [];

  const store = yield* WorkflowStore;
  const jobs = yield* EngineJobs;
  const dropped: string[] = [];

  const emits = envelope.emits.filter((emit) => {
    const refusal = emitRefusal(emit.type, context.workflow, context.start);

    if (refusal) dropped.push(refusal);

    return refusal === null;
  });

  if (emits.length === 0) return dropped;

  yield* store.recordEvents(
    emits.map((emit) => ({
      workspaceId: context.run.workspaceId,
      type: emit.type,
      subjectId: emit.subjectId,
      actorUserId: context.run.actsAs,
    })),
  );
  yield* jobs.wake();

  return dropped;
});

/** Runs one code execution in eve; the patch for its step or item. */
export const runCode = Effect.fnUntraced(function* (
  context: PassContext,
  node: WorkflowNode,
  inputs: JsonObject,
  itemIndex: number | null,
  attempt: number,
) {
  const runner = yield* StepRunner;
  const access = yield* StepAccess;
  const token = yield* tokenFor(context, node, itemIndex, attempt);

  const reply = yield* withInfraRetries(
    runner.run(
      stepRequest({
        runId: context.run.id,
        nodeKey: node.key,
        itemIndex,
        preview: context.preview,
        code: node.code ?? "",
        inputs,
        grants: runnerGrants(stepGrants(node.tools), access.readOnlyTool),
        token,
        apiUrl: access.apiUrl,
      }),
    ),
    (result) => result.kind === "unreachable",
  );

  const finishedAt = yield* nowDate;
  const at = finishedAt.getTime();

  if (reply.kind === "unreachable")
    return {
      patch: { status: "failed", error: `The step could not start: ${reply.error}`, finishedAt },
      skip: null,
    } satisfies CodeResult;

  if (reply.kind === "broke")
    return {
      patch: { status: "failed", error: reply.error, log: reply.log || null, finishedAt },
      skip: null,
    } satisfies CodeResult;

  const { envelope } = reply;
  const log = reply.log || null;
  const wouldDo = envelope.wouldDo.length > 0 ? envelope.wouldDo : null;

  if (envelope.kind === "error")
    return {
      patch: { status: "failed", error: errorText(envelope), log, wouldDo, finishedAt },
      skip: null,
    } satisfies CodeResult;

  if (envelope.kind === "wait") {
    const resumeAt = new Date(Math.max(resumeAtOf(envelope.wait, at), at + MIN_WAIT_MS));

    return {
      patch: {
        status: "waiting",
        resumeAt,
        resumeState: envelope.wait?.state ?? null,
        log,
        wouldDo,
        finishedAt,
      },
      skip: null,
    } satisfies CodeResult;
  }

  // `ok` and `skip` both succeed; their emits are recorded, except in a preview.
  const dropped = yield* recordEmits(context, envelope);
  const emitLog = dropped.length > 0 ? [log, ...dropped].filter(Boolean).join("\n") : log;

  return (
    envelope.kind === "skip"
      ? {
          patch: { status: "succeeded", output: null, log: emitLog, wouldDo, finishedAt },
          skip: envelope.reason || "The step skipped the rest of the run.",
        }
      : {
          patch: {
            status: "succeeded",
            output: envelope.output ?? null,
            log: emitLog,
            wouldDo,
            finishedAt,
          },
          skip: null,
        }
  ) satisfies CodeResult;
});

/** What one code execution leaves: the patch, and the reason when it skipped the rest. */
interface CodeResult {
  readonly patch: StepPatch;
  readonly skip: string | null;
}

/** A code step's execution, counting its compute towards the run's 30 minutes (spec 5.3). */
export const runCodeStep = Effect.fnUntraced(function* (
  context: PassContext,
  node: WorkflowNode,
  row: StepRow,
  steps: readonly StepRow[],
) {
  const store = yield* WorkflowStore;
  const kv = yield* engineKv;

  const claimed = yield* store.updateStep(
    context.run.id,
    node.key,
    { status: "running", attempt: row.attempt + 1, startedAt: yield* nowDate, finishedAt: null },
    ["pending", "waiting"],
  );

  if (!claimed) return;

  const startedAt = yield* Clock.currentTimeMillis;
  const kept = Number(yield* kv.get(computeKey(context.run.id, node.key)));
  const before = Math.max(Number.isFinite(kept) ? kept : 0, lastExecutionMs(row));

  const inputs = inputsFor(
    context,
    node,
    steps,
    row.status === "waiting" ? row.resumeState : null,
    null,
  );

  const { patch, skip }: CodeResult = yield* runCode(context, node, inputs, null, row.attempt + 1);

  // Every execution counts towards the run's compute, not only the latest one.
  yield* kv.set(
    computeKey(context.run.id, node.key),
    String(before + Math.max(0, (yield* Clock.currentTimeMillis) - startedAt)),
    COMPUTE_MARK_SECONDS,
  );

  yield* store.updateStep(
    context.run.id,
    node.key,
    patch.status === "waiting" ? patch : { ...patch, resumeAt: null, resumeState: null },
    ["running"],
  );

  if (skip !== null) yield* store.updateRun(context.run.id, { skippedReason: skip }, ["running"]);
});
