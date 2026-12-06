import type { WorkflowNode } from "@comp/workflows/definition";
import { aggregateItems, type ItemResult, planItems } from "@comp/workflows/each";
import { LIMITS, MAX_PARALLEL_STEPS } from "@comp/workflows/model";
import { Clock, Effect } from "effect";
import {
  type ItemPatch,
  type ItemRow,
  type StepPatch,
  type StepRow,
  WorkflowStore,
} from "../workflow-store.ts";
import { settleEarly, startSession } from "./agent.ts";
import { runCode } from "./code.ts";
import { nowDate, recover } from "./context.ts";
import { EngineSettings } from "./ports.ts";
import { agentLeaseMs, inputsFor, isFinished, jsonOf, previewEachLog } from "./rules.ts";
import { itemMember, WorkflowSlots } from "./slots.ts";
import type { PassContext } from "./types.ts";

/** `each` steps (spec 4.4): their items, as slots allow, and their aggregate. */

/** Plans an `each` step's batches into item rows; the step waits for them. */
export const planEach = Effect.fnUntraced(function* (
  context: PassContext,
  node: WorkflowNode,
  row: StepRow,
  steps: readonly StepRow[],
) {
  const each = node.each;

  if (!each) return;

  const store = yield* WorkflowStore;
  const inputs = inputsFor(context, node, steps, null, null);
  const plan = planItems(inputs[each.from], each, context.preview);

  if (!plan.ok) {
    yield* store.updateStep(
      context.run.id,
      node.key,
      {
        status: "failed",
        error: plan.error,
        attempt: row.attempt + 1,
        finishedAt: yield* nowDate,
      },
      ["pending"],
    );

    return;
  }

  const { newId } = yield* EngineSettings;

  yield* store.insertItems(
    context.run,
    node.key,
    plan.batches.map((batch) => ({ id: newId("workflow_step_item"), items: batch })),
  );

  const waiting: StepPatch = {
    status: "waiting",
    attempt: row.attempt + 1,
    startedAt: yield* nowDate,
  };

  // A preview runs only the first batches: say what the real run would take.
  const patch = context.preview ? { ...waiting, log: previewEachLog(plan) } : waiting;

  yield* store.updateStep(context.run.id, node.key, patch, ["pending"]);
});

/**
 * Starts an `each` step's next items as slots allow, and finishes the step once every item
 * settled. `blocked` when items wait for a slot; `finished` when the step just ended; `ran` when
 * code items ran to their end in this call; `left` when pending items remain that a free slot
 * could start (the call starts at most four).
 */
export const continueEach = Effect.fnUntraced(function* (context: PassContext, node: WorkflowNode) {
  const store = yield* WorkflowStore;
  const slots = yield* WorkflowSlots;
  const { run, workflow } = context;
  const items = yield* store.items(run.id, node.key);
  const pending = items.filter((item) => item.status === "pending");
  const starting: ItemRow[] = [];
  let blocked = false;

  for (const item of pending) {
    if (starting.length >= MAX_PARALLEL_STEPS) break;

    const at = yield* Clock.currentTimeMillis;
    const lease = node.agent ? agentLeaseMs(node) : LIMITS.codeStepMs + 60_000;

    // The pass holds one slot itself, so items may use one more.
    const taken = yield* slots.acquire(
      run.workspaceId,
      run.workflowId,
      itemMember(run.id, node.key, item.index),
      at,
      at + lease,
      workflow.concurrency + 1,
    );

    if (!taken) {
      blocked = true;
      break;
    }

    starting.push(item);
  }

  if (starting.length > 0) {
    const steps = yield* store.steps(run.id);

    yield* Effect.forEach(starting, (item) => startItem(context, node, item, steps), {
      concurrency: "unbounded",
      discard: true,
    });
  }

  const settled = yield* store.items(run.id, node.key);
  const ran = starting.length > 0 && !node.agent;
  const left = !blocked && settled.some((item) => item.status === "pending");

  if (settled.length === 0 || settled.some((item) => !isFinished(item.status)))
    return { blocked, finished: false, ran, left };

  const results: ItemResult[] = settled.map((item) => ({
    index: item.index,
    status:
      item.status === "succeeded" ? "succeeded" : item.status === "failed" ? "failed" : "canceled",
    output: item.output ?? null,
  }));

  const aggregate = aggregateItems(results, node.each?.failWhen ?? "all");
  const failed = settled.filter((item) => item.status === "failed");
  const firstError = failed.toSorted((a, b) => a.index - b.index)[0]?.error;

  const finished = yield* store.updateStep(
    run.id,
    node.key,
    aggregate.failed
      ? {
          status: "failed",
          output: jsonOf(aggregate.output),
          error: `${failed.length} of ${settled.length} items failed${firstError ? `: ${firstError}` : "."}`,
          finishedAt: yield* nowDate,
        }
      : {
          status: "succeeded",
          output: jsonOf(aggregate.output),
          finishedAt: yield* nowDate,
        },
    ["waiting"],
  );

  return { blocked: false, finished, ran, left: false };
});

/** One item: an agent session, or a code execution that ends here. */
const startItem = Effect.fnUntraced(function* (
  context: PassContext,
  node: WorkflowNode,
  item: ItemRow,
  steps: readonly StepRow[],
) {
  const store = yield* WorkflowStore;
  const slots = yield* WorkflowSlots;
  const { run, workflow } = context;
  const member = itemMember(run.id, node.key, item.index);

  const failItem = Effect.gen(function* () {
    yield* store.updateItem(
      run.id,
      node.key,
      item.index,
      {
        status: "failed",
        error: "The workflow engine could not run this item.",
        finishedAt: yield* nowDate,
      },
      ["pending", "running"],
    );
    yield* slots.release(run.workspaceId, workflow.id, member);
  });

  yield* runItem(context, node, item, steps).pipe(
    recover(`workflows: item ${run.id}/${node.key}/${item.index} failed in the engine`, failItem),
  );
});

const runItem = Effect.fnUntraced(function* (
  context: PassContext,
  node: WorkflowNode,
  item: ItemRow,
  steps: readonly StepRow[],
) {
  const store = yield* WorkflowStore;
  const slots = yield* WorkflowSlots;
  const { run, workflow } = context;
  const member = itemMember(run.id, node.key, item.index);
  const attempt = item.attempt + 1;
  const batch = Array.isArray(item.items) ? item.items : [];

  const claimed = yield* store.updateItem(
    run.id,
    node.key,
    item.index,
    { status: "running", attempt, startedAt: yield* nowDate },
    ["pending"],
  );

  if (!claimed) {
    yield* slots.release(run.workspaceId, workflow.id, member);

    return;
  }

  const inputs = inputsFor(context, node, steps, null, { items: batch, index: item.index });

  if (node.agent) {
    const patch = yield* startSession(
      context,
      node,
      inputs,
      { items: batch, index: item.index },
      attempt,
    );

    const stored = yield* store.updateItem(run.id, node.key, item.index, patch, ["running"]);

    if (patch.status !== "waiting") yield* slots.release(run.workspaceId, workflow.id, member);
    else if (stored) yield* settleEarly(run, node.key, item.index, patch.eveSessionId);

    return;
  }

  const { patch } = yield* runCode(context, node, inputs, item.index, attempt);

  // An item cannot wait; a `comp.wait` in an item fails it.
  const itemPatch: ItemPatch =
    patch.status === "waiting"
      ? {
          status: "failed",
          error: "An item of an each step cannot wait.",
          finishedAt: patch.finishedAt ?? null,
        }
      : {
          status: patch.status === "succeeded" ? "succeeded" : "failed",
          output: patch.output ?? null,
          error: patch.error ?? null,
          finishedAt: patch.finishedAt ?? null,
        };

  yield* store.updateItem(run.id, node.key, item.index, itemPatch, ["running"]);
  yield* slots.release(run.workspaceId, workflow.id, member);
});
