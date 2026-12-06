import { builtinStepOf, type WorkflowDefinition } from "@comp/workflows/definition";
import { readySteps, type StepStates } from "@comp/workflows/graph";
import { MAX_PARALLEL_STEPS } from "@comp/workflows/model";
import { Clock, Effect } from "effect";
import { decodeVersion } from "../workflow-plan.ts";
import { type RunRow, type StepRow, WorkflowStore } from "../workflow-store.ts";
import { continueEach } from "./each.ts";
import { type EngineCall, engineKv, nowDate, recover } from "./context.ts";
import { finish } from "./finish.ts";
import {
  BLOCKED_MARK_SECONDS,
  BUSY_DELAY_MS,
  busyKey,
  computeKey,
  LIVE_STATUSES,
  PASS_LEASE_MS,
  PASS_MARK_SECONDS,
  passKey,
  rewakeKey,
} from "./keys.ts";
import { EngineJobs } from "./ports.ts";
import { lastExecutionMs, runStart } from "./rules.ts";
import { actorFor, failRun, mirror } from "./runs.ts";
import { runMember, WorkflowSlots } from "./slots.ts";
import { executeStep } from "./steps.ts";
import type { PassContext } from "./types.ts";

/** Advancing a run (spec 5.1): the claim, the slot, the pass, and the slot after it. */

/**
 * Compute the run's code steps used so far (spec 5.3: 30 minutes per run). A step that resumes
 * after `comp.wait` counts every execution: its row keeps only the latest, so the total is kept
 * beside it.
 */
const computeUsed = Effect.fnUntraced(function* (context: PassContext, steps: readonly StepRow[]) {
  const kv = yield* engineKv;

  const code = new Set(
    context.definition.nodes.filter((node) => !node.agent).map((node) => node.key),
  );

  const spent = yield* Effect.forEach(
    steps,
    (step) =>
      code.has(step.nodeKey)
        ? kv.get(computeKey(context.run.id, step.nodeKey)).pipe(
            Effect.map((value) => {
              const kept = Number(value);

              return Math.max(Number.isFinite(kept) ? kept : 0, lastExecutionMs(step));
            }),
          )
        : Effect.succeed(0),
    { concurrency: "unbounded" },
  );

  return spent.reduce((sum, ms) => sum + ms, 0);
});

/** Renews the run's slot and pass mark, so the reaper never starts a second pass of it. */
const renewPass = Effect.fnUntraced(function* (run: RunRow) {
  const slots = yield* WorkflowSlots;
  const kv = yield* engineKv;
  const at = yield* Clock.currentTimeMillis;

  yield* kv.set(passKey(run.id), "1", PASS_MARK_SECONDS);
  yield* slots.acquire(
    run.workspaceId,
    run.workflowId,
    runMember(run.id),
    at,
    at + PASS_LEASE_MS,
    Number.MAX_SAFE_INTEGER,
  );
});

/** Step states for readiness: a `comp.wait` step whose time has come is ready again. */
function readinessStates(
  definition: WorkflowDefinition,
  rows: ReadonlyMap<string, StepRow>,
  now: number,
): StepStates {
  const states: Record<string, StepRow["status"]> = {};

  for (const node of definition.nodes) {
    const row = rows.get(node.key);

    if (!row) continue;

    const due =
      row.status === "waiting" &&
      !node.agent &&
      !node.each &&
      row.resumeAt !== null &&
      row.resumeAt.getTime() <= now;

    states[node.key] = due ? "pending" : row.status;
  }

  return states;
}

/**
 * Runs ready steps until none is left, then finishes the pass (spec 5.1 steps 3 to 5). Returns
 * when the run's slot lease must last until (an agent step is working), or null to free it.
 */
const pass = Effect.fnUntraced(function* (context: PassContext): EngineCall<number | null> {
  const store = yield* WorkflowStore;
  const { run, definition } = context;
  const nodes = new Map(definition.nodes.map((node) => [node.key, node]));
  let itemsBlocked = false;
  let itemsLeft = false;

  for (let round = 0; round < definition.nodes.length * 4 + 8; round += 1) {
    const current = yield* store.run(run.id);

    if (current?.status !== "running") return null;

    // Renew the slot and the pass mark before each round: code items and steps take minutes,
    // and a lapsed mark lets the reaper start a second pass of the same run.
    yield* renewPass(current);

    const steps = yield* store.steps(run.id);
    const rows = new Map(steps.map((step) => [step.nodeKey, step]));
    const states = readinessStates(definition, rows, yield* Clock.currentTimeMillis);
    const skipped = current.skippedReason !== null;

    // `each` steps in progress start their next items, or finish.
    let moved = false;

    itemsBlocked = false;
    itemsLeft = false;

    for (const node of definition.nodes) {
      const row = rows.get(node.key);

      if (node.each && row?.status === "waiting") {
        // Each call can wait minutes for its code items: renew before every one, so the round
        // never outlives the pass mark.
        yield* renewPass(current);

        const result = yield* continueEach({ ...context, run: current }, node);

        itemsBlocked ||= result.blocked;
        itemsLeft ||= result.left;
        // Code items finish inside this call, so their next items can start at once.
        moved ||= result.finished || result.ran;
      }
    }

    if (moved) continue;

    const ready = skipped ? [] : readySteps(definition, states);

    if (ready.length === 0) break;

    const used = yield* computeUsed(context, steps);

    // Up to four steps at once, then read again.
    yield* Effect.forEach(
      ready.slice(0, MAX_PARALLEL_STEPS),
      (key) => {
        const node = nodes.get(key);
        const row = rows.get(key);

        return node && row
          ? executeStep({ ...context, run: current }, node, row, steps, used)
          : Effect.void;
      },
      { concurrency: "unbounded", discard: true },
    );
  }

  return yield* finish(context, itemsBlocked, itemsLeft);
});

/** The pass of a run that holds its slot; the time its slot must be held until, or null. */
const runPass = Effect.fnUntraced(function* (
  before: RunRow,
  started: RunRow,
  context: Omit<PassContext, "run" | "start" | "preview">,
  version: Parameters<typeof actorFor>[1],
): EngineCall<number | null> {
  const store = yield* WorkflowStore;
  const { workflow, definition } = context;
  let run = started;

  // A check's run comes from the hub with its start time set; its added steps still act as
  // the version's publisher, checked here (ADR 0057).
  if (before.startedAt === null || builtinStepOf(definition)) {
    const actor = yield* actorFor(run, version);

    if ("error" in actor) {
      if (actor.publisherLeft) yield* store.suspendWorkflow(workflow.id, "publisher_left");

      yield* failRun(run, workflow, actor.error);

      return null;
    }

    const patch = { actsAs: actor.userId, startedAt: before.startedAt ?? (yield* nowDate) };

    yield* store.updateRun(run.id, patch, ["running"]);
    run = { ...run, ...patch };
  }

  yield* mirror(run, workflow);

  return yield* pass({
    run,
    workflow,
    definition,
    start: runStart(run),
    preview: run.triggerType === "preview",
  });
});

/** One `run` job. `busy` when the workflow has no free slot: the worker delays the job. */
export const advance = Effect.fnUntraced(function* (runId: string): EngineCall<"busy" | "done"> {
  const store = yield* WorkflowStore;
  const slots = yield* WorkflowSlots;
  const jobs = yield* EngineJobs;
  const kv = yield* engineKv;
  const before = yield* store.claimRun(runId);

  if (!before) {
    // Another pass has the run. This job may carry news that pass already read past (a settle
    // that came while it ran), so try once more a little later; the reaper is the last resort.
    const current = yield* store.run(runId);

    if (current?.status === "running" && (yield* kv.increment(rewakeKey(runId), 5)) === 1)
      yield* jobs.run(runId, (yield* Clock.currentTimeMillis) + BUSY_DELAY_MS);

    return "done";
  }

  const run: RunRow = { ...before, status: "running" };
  const workflow = yield* store.workflow(run.workflowId);
  const version = yield* store.version(run.versionId);
  const definition = decodeVersion(version);

  if (!workflow || !version || !definition) {
    yield* failRun(run, workflow, "The workflow's version can't be read.");

    return "done";
  }

  const at = yield* Clock.currentTimeMillis;
  const member = runMember(run.id);

  if (
    !(yield* slots.acquire(
      run.workspaceId,
      run.workflowId,
      member,
      at,
      at + PASS_LEASE_MS,
      workflow.concurrency,
    ))
  ) {
    yield* store.updateRun(run.id, { status: before.status }, ["running"]);

    // One retry job per run while the slots stay full. Other jobs for the run (the reaper's,
    // a settle's) end here, so they cannot pile up behind the slot.
    if ((yield* kv.increment(busyKey(run.id), BLOCKED_MARK_SECONDS)) === 1)
      yield* jobs.run(run.id, (yield* Clock.currentTimeMillis) + BUSY_DELAY_MS);

    return "busy";
  }

  yield* kv.set(passKey(run.id), "1", PASS_MARK_SECONDS);

  let holdUntil: number | null = null;

  /** After the pass, failed or not: free the slot, or hold it while an agent step works. */
  const afterPass = Effect.gen(function* () {
    yield* kv.delete(passKey(run.id)).pipe(Effect.ignore);

    if (holdUntil === null) {
      yield* slots.release(run.workspaceId, run.workflowId, member);

      return;
    }

    // An agent step is working: the run keeps its slot until the session's lease ends.
    yield* slots.acquire(
      run.workspaceId,
      run.workflowId,
      member,
      yield* Clock.currentTimeMillis,
      holdUntil,
      Number.MAX_SAFE_INTEGER,
    );

    // A cancel that came while the pass finished released the slot before this hold took it
    // again: look once more after the hold, so a canceled run never keeps a slot.
    const after = yield* store.run(run.id);

    if (!after || !LIVE_STATUSES.includes(after.status))
      yield* slots.release(run.workspaceId, run.workflowId, member);
  });

  yield* runPass(before, run, { workflow, definition }, version).pipe(
    Effect.tap((until) =>
      Effect.sync(() => {
        holdUntil = until;
      }),
    ),
    recover(
      `workflows: run ${run.id} failed in the engine`,
      failRun(run, workflow, "The workflow engine could not run this workflow."),
    ),
    Effect.onExit(() => afterPass),
  );

  return "done";
});
