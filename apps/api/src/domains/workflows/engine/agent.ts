import { agentOperationId, agentOutputSchema, checkAgentResult } from "@comp/workflows/agent";
import type { WorkflowNode } from "@comp/workflows/definition";
import type { JsonObject, JsonValue } from "@comp/workflows/json";
import { Clock, Effect, Option, Result } from "effect";
import type { AgentCaller } from "../../chats/chat-agent.ts";
import { decodeVersion } from "../workflow-plan.ts";
import {
  type ItemPatch,
  type RunRow,
  type StepPatch,
  type StepRow,
  WorkflowStore,
} from "../workflow-store.ts";
import { type EngineCall, engineKv, nowDate, withInfraRetries } from "./context.ts";
import {
  AGENT_QUESTION_ERROR,
  AGENT_UNFINISHED_ERROR,
  EARLY_SETTLE_SECONDS,
  earlyKey,
} from "./keys.ts";
import { EngineJobs, EngineSettings } from "./ports.ts";
import { agentLeaseMs, agentMessage, decodeEarlySettle, inputsFor } from "./rules.ts";
import { AgentSessions, type SessionOutcome } from "./sessions.ts";
import { itemMember, WorkflowSlots } from "./slots.ts";
import type { PassContext, SettleInput, SettleResult } from "./types.ts";

/** Agent steps (spec 4.3): their sessions, and settling them when a turn ends (spec 5.1, 5.3). */

/** The caller an agent session acts for (spec 4.3, 7.1). */
export const agentCaller = Effect.fnUntraced(function* (
  run: RunRow,
  node: WorkflowNode,
  preview: boolean,
  itemIndex: number | null,
) {
  const store = yield* WorkflowStore;
  const userId = run.actsAs;
  const user = userId ? yield* store.user(userId) : null;

  if (!userId || !user) return null;

  const record =
    run.subjectId &&
    (run.subjectKind === "company" || run.subjectKind === "contact" || run.subjectKind === "deal")
      ? { kind: run.subjectKind, id: run.subjectId }
      : null;

  const caller: AgentCaller = {
    id: userId,
    name: user.name,
    email: user.email,
    workspaceId: run.workspaceId,
    // Plan mode in a preview (ADR 0022); Bypass is never allowed in workflows.
    permissionMode: preview ? "plan" : (node.agent?.permissionMode ?? "auto"),
    origin: "workflow",
    workflowStep: { runId: run.id, nodeKey: node.key, itemIndex },
  };

  return record ? { ...caller, record } : caller;
});

/** Starts an agent session for a step or an item; the patch that records it. */
export const startSession = Effect.fnUntraced(function* (
  context: PassContext,
  node: WorkflowNode,
  inputs: JsonObject,
  item: { readonly items: readonly JsonValue[]; readonly index: number } | null,
  attempt: number,
) {
  const sessions = yield* AgentSessions;
  const caller = yield* agentCaller(context.run, node, context.preview, item?.index ?? null);
  const finishedAt = yield* nowDate;

  if (!caller || !node.agent) {
    const failed: ItemPatch & StepPatch = {
      status: "failed",
      error: "Nobody in the workspace can run this step.",
      finishedAt,
    };

    return failed;
  }

  const message = agentMessage(node, inputs, item?.items ?? null);
  const operationId = agentOperationId(context.run.id, node.key, attempt, item?.index ?? null);
  const schema = agentOutputSchema(node.agent.returns);

  const started = yield* withInfraRetries(
    Effect.result(sessions.start(caller, message, operationId, schema)),
    Result.isFailure,
  );

  if (Result.isFailure(started)) {
    const failed: ItemPatch & StepPatch = {
      status: "failed",
      error: `The agent could not start: ${started.failure.message}`,
      finishedAt,
    };

    return failed;
  }

  const waiting: ItemPatch & StepPatch = {
    status: "waiting",
    eveSessionId: started.success,
    leaseUntil: new Date((yield* Clock.currentTimeMillis) + agentLeaseMs(node)),
  };

  return waiting;
});

/** An agent step: claims its row, starts its session, and settles a turn that already ended. */
export const startAgentStep = Effect.fnUntraced(function* (
  context: PassContext,
  node: WorkflowNode,
  row: StepRow,
  steps: readonly StepRow[],
) {
  const store = yield* WorkflowStore;
  const attempt = row.attempt + 1;

  const claimed = yield* store.updateStep(
    context.run.id,
    node.key,
    { status: "running", attempt, startedAt: yield* nowDate, finishedAt: null },
    ["pending"],
  );

  if (!claimed) return;

  const patch = yield* startSession(
    context,
    node,
    inputsFor(context, node, steps, null, null),
    null,
    attempt,
  );

  if (yield* store.updateStep(context.run.id, node.key, patch, ["running"]))
    yield* settleEarly(context.run, node.key, null, patch.eveSessionId);
});

/** Marks an agent step or item from how its session ended, then wakes the run. */
export const settleFrom = Effect.fnUntraced(function* (
  run: RunRow,
  node: WorkflowNode,
  itemIndex: number | null,
  outcome: SessionOutcome,
) {
  const store = yield* WorkflowStore;
  const slots = yield* WorkflowSlots;
  const jobs = yield* EngineJobs;
  const finishedAt = yield* nowDate;
  let patch: StepPatch & ItemPatch;

  if (outcome.turn === "paused")
    patch = { status: "failed", error: AGENT_QUESTION_ERROR, finishedAt };
  else if (outcome.turn === "running")
    patch = { status: "failed", error: AGENT_UNFINISHED_ERROR, finishedAt };
  else if (outcome.turn === "ended")
    patch = {
      status: "failed",
      error: "The agent's session ended before it finished.",
      finishedAt,
    };
  else if (outcome.outcome !== "completed")
    patch = {
      status: "failed",
      error:
        outcome.outcome === "cancelled"
          ? "The agent's turn was cancelled."
          : "The agent's turn failed.",
      finishedAt,
    };
  else {
    const check = checkAgentResult(node.agent?.returns ?? [], outcome.result);

    patch = check.ok
      ? { status: "succeeded", output: check.output, error: null, finishedAt }
      : { status: "failed", error: check.error, finishedAt };
  }

  const marked =
    itemIndex === null
      ? yield* store.updateStep(run.id, node.key, { ...patch, leaseUntil: null }, ["waiting"])
      : yield* store.updateItem(run.id, node.key, itemIndex, { ...patch, leaseUntil: null }, [
          "waiting",
        ]);

  if (itemIndex !== null)
    yield* slots.release(run.workspaceId, run.workflowId, itemMember(run.id, node.key, itemIndex));

  if (marked) yield* jobs.run(run.id);

  return marked;
});

/** The agent step a session belongs to, when the session is still the one it waits on. */
export const waitingAgent = Effect.fnUntraced(function* (
  runId: string,
  nodeKey: string,
  itemIndex: number | null,
  sessionId: string,
) {
  const store = yield* WorkflowStore;
  const run = yield* store.run(runId);

  if (!run) return null;

  const definition = decodeVersion(yield* store.version(run.versionId));

  const node = definition?.nodes.find((candidate) => candidate.key === nodeKey && candidate.agent);

  if (!node) return { run, node: null, starting: false };

  const row =
    itemIndex === null
      ? (yield* store.steps(run.id)).find((step) => step.nodeKey === nodeKey)
      : (yield* store.items(run.id, nodeKey)).find((item) => item.index === itemIndex);

  const live = row?.status === "waiting" && row.eveSessionId === sessionId;
  // The step claimed its row and is still starting the session: the session id is not stored.
  const starting = row?.status === "running" && row.eveSessionId === null;

  return { run, node: live ? node : null, starting };
});

/**
 * A settle that came while the step was still storing its session (a fast turn, or a start
 * that eve made before a retried request returned): settle it now that the session is stored.
 */
export const settleEarly = Effect.fnUntraced(function* (
  run: RunRow,
  nodeKey: string,
  itemIndex: number | null,
  sessionId: string | null | undefined,
) {
  if (!sessionId) return;

  const kv = yield* engineKv;

  const early = Option.getOrNull(
    decodeEarlySettle(yield* kv.take(earlyKey(run.id, nodeKey, itemIndex))),
  );

  if (early?.sessionId !== sessionId) return;

  yield* settle(run.workspaceId, {
    runId: run.id,
    nodeKey,
    itemIndex,
    sessionId,
    outcome: early.outcome,
  });
});

/** Reads how the session's turn ended, again while its recorded stream lags behind the hook. */
const readSettled = Effect.fnUntraced(function* (caller: AgentCaller, sessionId: string) {
  const sessions = yield* AgentSessions;
  const { settleReadWaitsMs } = yield* EngineSettings;
  let outcome = yield* sessions.read(caller, sessionId);

  // The hook fired, so the turn ended; the recorded stream may lag a moment behind it.
  // Read again a few times before the lease (up to 2 hours) is the only way left.
  for (const wait of settleReadWaitsMs) {
    if (outcome.turn !== "running") break;

    yield* Effect.sleep(wait);
    outcome = yield* sessions.read(caller, sessionId);
  }

  return outcome;
});

/** The agent's `workflow-settle` hook: a turn of an agent step's session ended. */
export const settle = Effect.fnUntraced(function* (
  workspaceId: string,
  input: SettleInput,
): EngineCall<SettleResult> {
  const kv = yield* engineKv;
  const found = yield* waitingAgent(input.runId, input.nodeKey, input.itemIndex, input.sessionId);

  if (!found || found.run.workspaceId !== workspaceId)
    return { ok: false, status: 404, message: "Run not found" };

  const { run, node } = found;

  if (!node) {
    // Kept until the step stores its session; nothing else would settle it before its lease.
    if (found.starting)
      yield* kv.set(
        earlyKey(input.runId, input.nodeKey, input.itemIndex),
        JSON.stringify({ sessionId: input.sessionId, outcome: input.outcome }),
        EARLY_SETTLE_SECONDS,
      );

    return { ok: true, settled: false };
  }

  let outcome: SessionOutcome;

  if (input.outcome === "paused") outcome = { turn: "paused" };
  else if (input.outcome !== "completed")
    outcome = { turn: "settled", outcome: input.outcome, result: undefined };
  else {
    const caller = yield* agentCaller(run, node, run.triggerType === "preview", input.itemIndex);

    if (!caller) outcome = { turn: "settled", outcome: "failed", result: undefined };
    else {
      const read = yield* Effect.result(readSettled(caller, input.sessionId));

      if (Result.isFailure(read)) {
        // The reaper reads it again when the lease passes.
        yield* Effect.logWarning(
          `workflows: reading session ${input.sessionId} failed`,
          read.failure,
        );

        return { ok: false, status: 502, message: "The agent's session could not be read." };
      }

      outcome = read.success;

      if (outcome.turn === "running")
        return { ok: false, status: 502, message: "The turn has not ended yet." };
    }
  }

  return { ok: true, settled: yield* settleFrom(run, node, input.itemIndex, outcome) };
});
