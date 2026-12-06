import { runOutcome, stepsToSkip } from "@comp/workflows/graph";
import { MAX_CONSECUTIVE_FAILURES } from "@comp/workflows/model";
import { Clock, Effect } from "effect";
import { type StepRow, WorkflowStore } from "../workflow-store.ts";
import { type EngineCall, engineKv, nowDate } from "./context.ts";
import { BLOCKED_MARK_SECONDS, BUSY_DELAY_MS, blockedKey } from "./keys.ts";
import { EngineJobs } from "./ports.ts";
import { mirror } from "./runs.ts";
import type { PassContext } from "./types.ts";

/**
 * Finishes a pass (spec 5.1 step 5): the run's outcome, or the jobs that wake it again. Returns
 * when the run's slot lease must last until (an agent step is working), or null to free it.
 */
export const finish = Effect.fnUntraced(function* (
  context: PassContext,
  itemsBlocked: boolean,
  itemsLeft: boolean,
): EngineCall<number | null> {
  const store = yield* WorkflowStore;
  const jobs = yield* EngineJobs;
  const kv = yield* engineKv;
  const { definition, workflow } = context;
  const run = yield* store.run(context.run.id);

  if (run?.status !== "running") return null;

  const steps = yield* store.steps(run.id);
  const rows = new Map(steps.map((step) => [step.nodeKey, step]));
  const states: Record<string, StepRow["status"]> = {};

  for (const step of steps) states[step.nodeKey] = step.status;

  const skipped = run.skippedReason !== null;
  const outcome = runOutcome(definition, states, skipped);
  const at = yield* nowDate;

  if (outcome === "succeeded" || outcome === "failed") {
    const toSkip = skipped
      ? definition.nodes.filter((node) => states[node.key] === "pending").map((node) => node.key)
      : stepsToSkip(definition, states);

    yield* Effect.forEach(
      toSkip,
      (key) => store.updateStep(run.id, key, { status: "skipped" }, ["pending"]),
      { concurrency: "unbounded", discard: true },
    );

    const failedStep = definition.nodes
      .map((node) => rows.get(node.key))
      .find((step) => step?.status === "failed");

    const patch =
      outcome === "succeeded"
        ? { status: "succeeded" as const, finishedAt: at }
        : {
            status: "failed" as const,
            error: failedStep?.error
              ? `${failedStep.nodeName}: ${failedStep.error}`
              : "A step failed.",
            finishedAt: at,
          };

    if (yield* store.updateRun(run.id, patch, ["running"])) {
      yield* mirror(run, workflow, patch);

      if (run.triggerType !== "preview") {
        const failures = yield* store.countRun(workflow.id, outcome === "failed");

        if (outcome === "failed" && failures >= MAX_CONSECUTIVE_FAILURES)
          yield* store.suspendWorkflow(workflow.id, "repeated_failures");
      }
    }

    return null;
  }

  if (outcome === "running") {
    // Steps are still ready (the round limit was reached): queue the run again.
    yield* store.updateRun(run.id, { status: "queued" }, ["running"]);
    yield* jobs.run(run.id);

    return null;
  }

  yield* store.updateRun(run.id, { status: "waiting" }, ["running"]);

  const waits = definition.nodes
    .map((node) => ({ node, row: rows.get(node.key) }))
    .filter(({ row }) => row?.status === "waiting");

  const resumes = waits.flatMap(({ node, row }) =>
    !node.agent && !node.each && row?.resumeAt ? [row.resumeAt.getTime()] : [],
  );

  if (resumes.length > 0) yield* jobs.run(run.id, Math.min(...resumes));

  // Items that could start now (the pass started its four, or ran out of rounds) start in the
  // next pass at once; items with no free slot try again a little later.
  // One retry job per run at a time: every settle wakes a pass, and each blocked pass would
  // otherwise add one more job that lives for as long as the slots stay full.
  if (itemsLeft) yield* jobs.run(run.id);
  else if (itemsBlocked && (yield* kv.increment(blockedKey(run.id), BLOCKED_MARK_SECONDS)) === 1)
    yield* jobs.run(run.id, (yield* Clock.currentTimeMillis) + BUSY_DELAY_MS);

  const leases = waits.flatMap(({ node, row }) =>
    node.agent && !node.each && row?.leaseUntil ? [row.leaseUntil.getTime()] : [],
  );

  return leases.length > 0 ? Math.max(...leases) + 60_000 : null;
});
