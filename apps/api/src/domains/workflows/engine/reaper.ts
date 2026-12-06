import { LIMITS } from "@comp/workflows/model";
import { Clock, Effect, Result } from "effect";
import type { StoreError } from "../../../platform/failures.ts";
import { WorkflowStore } from "../workflow-store.ts";
import { agentCaller, settleFrom, waitingAgent } from "./agent.ts";
import { engineKv, recover } from "./context.ts";
import {
  LOST_RUN_MS,
  PREVIEW_RETENTION_MS,
  PRUNE_BATCH,
  PRUNE_CURSOR,
  PRUNE_CURSOR_SECONDS,
  PRUNE_PER_TICK,
  PRUNE_WINDOWS,
  passKey,
  RECONCILE_EVERY_SECONDS,
  RECONCILE_MARK,
  RUN_RETENTION_MS,
  STALE_RECORD_MS,
} from "./keys.ts";
import { EngineJobs, EngineSettings } from "./ports.ts";
import { reconcileRecords } from "./research.ts";
import { AgentSessions, type SessionOutcome } from "./sessions.ts";
import { itemMember, WorkflowSlots } from "./slots.ts";
import type { ReapSummary } from "./types.ts";

/** The reaper (spec 5.3): lost leases and jobs, stalled steps, idle waits, retention. */

/** Deletes in batches, each its own statement, until one comes back short or the tick's share. */
const pruneInBatches = Effect.fnUntraced(function* (
  prune: (limit: number) => Effect.Effect<number, StoreError>,
) {
  let total = 0;

  while (total < PRUNE_PER_TICK) {
    const limit = Math.min(PRUNE_BATCH, PRUNE_PER_TICK - total);
    const deleted = yield* prune(limit);

    total += deleted;

    if (deleted < limit) break;
  }

  return total;
});

/**
 * Run retention for one tick: a few windows of finished runs in finish order, going on from
 * where the last tick stopped. Once a window reaches the cutoff the cursor goes back to the
 * oldest run, so runs that a newer run has since replaced as a record's latest are deleted on
 * the next pass.
 */
const pruneRuns = Effect.fnUntraced(function* (before: Date) {
  const store = yield* WorkflowStore;
  const kv = yield* engineKv;
  const { pruneWindow } = yield* EngineSettings;
  let cursor = yield* kv.get(PRUNE_CURSOR);
  let deleted = 0;

  for (let window = 0; window < PRUNE_WINDOWS && deleted < PRUNE_PER_TICK; window += 1) {
    const batch = yield* store.pruneRuns(
      before,
      cursor,
      Math.min(PRUNE_BATCH, PRUNE_PER_TICK - deleted),
      pruneWindow,
    );

    deleted += batch.deleted;
    cursor = batch.cursor;

    // The cutoff: the next tick starts over from the oldest run.
    if (cursor === null) break;
  }

  yield* cursor === null
    ? kv.delete(PRUNE_CURSOR)
    : kv.set(PRUNE_CURSOR, cursor, PRUNE_CURSOR_SECONDS);

  return deleted;
});

/** Agent steps and items whose session lease passed: settled from what their session says. */
const reapLeases = Effect.fnUntraced(function* (at: number) {
  const store = yield* WorkflowStore;
  const sessions = yield* AgentSessions;
  let settled = 0;

  for (const lease of yield* store.expiredLeases(new Date(at))) {
    const found = yield* waitingAgent(lease.runId, lease.nodeKey, lease.itemIndex, lease.sessionId);

    if (!found?.node) continue;

    const caller = yield* agentCaller(
      found.run,
      found.node,
      found.run.triggerType === "preview",
      lease.itemIndex,
    );

    let outcome: SessionOutcome = { turn: "running" };

    if (caller) {
      const read = yield* Effect.result(sessions.read(caller, lease.sessionId));

      if (Result.isSuccess(read)) outcome = read.success;
      else
        yield* Effect.logWarning(
          `workflows: reaper could not read session ${lease.sessionId}`,
          read.failure,
        );
    }

    if (!(yield* settleFrom(found.run, found.node, lease.itemIndex, outcome))) continue;

    settled += 1;

    // The step failed, but its session would go on working on the record (the comp agent has no
    // idle timeout) beside a retry or the next run: end it.
    if (outcome.turn === "running" || outcome.turn === "paused")
      yield* sessions
        .end(caller, lease.sessionId, "The workflow step gave up on this session.")
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning(`workflows: reaper could not end session ${lease.sessionId}`, cause),
          ),
        );
  }

  return settled;
});

/** Code steps and code items that never reported: the worker or the sandbox died. */
const reapStalled = Effect.fnUntraced(function* (at: number) {
  const store = yield* WorkflowStore;
  const slots = yield* WorkflowSlots;
  const jobs = yield* EngineJobs;
  const kv = yield* engineKv;
  let stalled = 0;

  for (const step of yield* store.stalledSteps(new Date(at - LIMITS.codeStepMs - 2 * 60_000))) {
    // A run whose pass still holds its mark is still working on them.
    if (yield* kv.get(passKey(step.runId))) continue;

    const patch = {
      status: "failed" as const,
      error: "The step stopped before it finished.",
      finishedAt: new Date(at),
    };

    const marked =
      step.itemIndex === null
        ? yield* store.updateStep(step.runId, step.nodeKey, patch, ["running"])
        : yield* store.updateItem(step.runId, step.nodeKey, step.itemIndex, patch, ["running"]);

    if (!marked) continue;

    const run = yield* store.run(step.runId);

    if (run && step.itemIndex !== null)
      yield* slots.release(
        run.workspaceId,
        run.workflowId,
        itemMember(run.id, step.nodeKey, step.itemIndex),
      );

    yield* jobs.run(step.runId);
    stalled += 1;
  }

  return stalled;
});

/** One reaper tick: what it settled, queued again and deleted. */
export const reap = Effect.fnUntraced(function* () {
  const store = yield* WorkflowStore;
  const jobs = yield* EngineJobs;
  const kv = yield* engineKv;
  const at = yield* Clock.currentTimeMillis;

  const summary: ReapSummary = {
    leases: 0,
    lost: 0,
    stalled: 0,
    waits: 0,
    prunedRuns: 0,
    prunedPreviews: 0,
    reconciled: 0,
  };

  summary.leases = yield* reapLeases(at);

  // Queued runs whose job was lost.
  for (const run of yield* store.liveRuns(["queued"], new Date(at - LOST_RUN_MS), 500)) {
    yield* jobs.run(run.id);
    summary.lost += 1;
  }

  // Running runs whose worker died mid-pass: no pass mark left.
  for (const run of yield* store.liveRuns(["running"], new Date(at - LOST_RUN_MS), 500)) {
    if (yield* kv.get(passKey(run.id))) continue;

    if (yield* store.updateRun(run.id, { status: "queued" }, ["running"])) {
      yield* jobs.run(run.id);
      summary.lost += 1;
    }
  }

  summary.stalled = yield* reapStalled(at);

  // Waiting runs that nothing will wake: a due `comp.wait` whose delayed job was lost, a settle
  // that came while a pass still ran, or items whose retry job was lost. `advance` claims the
  // run, so an extra job does nothing twice.
  for (const runId of yield* store.idleWaits(new Date(at), new Date(at - LOST_RUN_MS))) {
    yield* jobs.run(runId);
    summary.waits += 1;
  }

  // The next tick deletes what this one left.
  yield* Effect.gen(function* () {
    summary.prunedRuns = yield* pruneRuns(new Date(at - RUN_RETENTION_MS));
    summary.prunedPreviews = yield* pruneInBatches((limit) =>
      store.prunePreviewVersions(new Date(at - PREVIEW_RETENTION_MS), limit),
    );
  }).pipe(recover("workflows: pruning old runs failed", Effect.void));

  if ((yield* kv.increment(RECONCILE_MARK, RECONCILE_EVERY_SECONDS)) === 1)
    summary.reconciled = yield* reconcileRecords(new Date(at - STALE_RECORD_MS));

  return summary;
});
