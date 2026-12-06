import { AgentUnavailable, Forbidden, Invalid, NotFound } from "@comp/core/api";
import type { JsonObject } from "@comp/workflows/json";
import { Clock, Duration, Effect } from "effect";
import { dieOnStoreError } from "../../../platform/failures.ts";
import {
  accessOf,
  checkOf,
  editableOf,
  memberOf,
  notFound,
  type WorkflowAccess,
  type WorkflowActor,
  type WorkflowFailure,
} from "../drafts/access.ts";
import { NOT_RUNNABLE_MESSAGE } from "../engine/keys.ts";
import type { WorkflowEngine, WorkflowRunRefused } from "../engine/workflow-engine.ts";
import type { WorkflowAdminStoreService } from "../workflow-admin-store.ts";
import { agentRunView, iso, runDetailView } from "./views.ts";

/** Runs for members and the agent (spec 6, 8): start, preview, stop, read and wait. */

const FINISHED = new Set(["succeeded", "failed", "canceled"]);

/** The longest the agent may hold a run read open. */
export const MAX_WAIT_SECONDS = 120;

/** The typed error for a run the engine refused to start. */
function refusedRun(refused: WorkflowRunRefused): WorkflowFailure {
  const { reason, message } = refused;

  if (reason === "not_found") return notFound();

  if (reason === "unavailable") return new AgentUnavailable({ message });

  if (reason === "not_runnable") return new Invalid({ message: NOT_RUNNABLE_MESSAGE });

  return new Invalid({
    message: reason === "not_published" ? "Publish the workflow before you run it." : message,
  });
}

/** Who reads a run: a run id, or the newest run (a preview or not). */
export type RunTarget =
  | { readonly runId: string }
  | { readonly latest: true; readonly preview: boolean };

export function runMethods(store: WorkflowAdminStoreService, engine: WorkflowEngine["Service"]) {
  const runOf = Effect.fnUntraced(function* (found: WorkflowAccess, runId: string) {
    const run = yield* store.run(found.workspaceId, runId);

    if (!run || run.workflowId !== found.workflow.id)
      return yield* new NotFound({ message: "Run not found" });

    return run;
  });

  const run = Effect.fn("Workflows.run")(function* (
    actor: WorkflowActor,
    id: string,
    input: { readonly requestKey: string; readonly input?: JsonObject | undefined },
  ) {
    const { workflow, workspaceId } = yield* accessOf(store, actor, id);

    if (checkOf(workflow)) return yield* new Invalid({ message: NOT_RUNNABLE_MESSAGE });

    if (workflow.status === "archived")
      return yield* new Invalid({ message: "Restore the workflow before you run it." });

    return yield* engine
      .startRun({
        workspaceId,
        workflowId: id,
        kind: "manual",
        input: input.input ?? null,
        requestKey: `run:${actor.userId}:${input.requestKey}`,
        startedBy: actor.userId,
      })
      .pipe(Effect.mapError(refusedRun));
  }, dieOnStoreError);

  const preview = Effect.fn("Workflows.preview")(function* (
    actor: WorkflowActor,
    id: string,
    input?: JsonObject,
  ) {
    const { workspaceId } = yield* editableOf(store, actor, id);

    return yield* engine
      .startRun({
        workspaceId,
        workflowId: id,
        kind: "preview",
        input: input ?? null,
        startedBy: actor.userId,
      })
      .pipe(Effect.mapError(refusedRun));
  }, dieOnStoreError);

  const cancelRun = Effect.fn("Workflows.cancelRun")(function* (
    actor: WorkflowActor,
    id: string,
    runId: string,
  ) {
    const found = yield* accessOf(store, actor, id);
    const row = yield* runOf(found, runId);

    if (!found.canEdit && row.startedBy !== actor.userId)
      return yield* new Forbidden({
        message: "Only the member who started this run, or an owner or admin, can stop it.",
      });

    return yield* engine.cancelRun(runId, found.workspaceId);
  }, dieOnStoreError);

  const runDetail = Effect.fn("Workflows.runDetail")(function* (
    actor: WorkflowActor,
    id: string,
    runId: string,
  ) {
    const found = yield* accessOf(store, actor, id);
    const row = yield* runOf(found, runId);

    return runDetailView(row, yield* store.steps(runId), yield* store.items(runId));
  }, dieOnStoreError);

  /**
   * A run for the agent, held open up to `waitSeconds` until it finishes (a server-side wait,
   * so neither the agent nor the browser polls). `latest` reads the newest run.
   */
  const agentRun = Effect.fn("Workflows.agentRun")(function* (
    actor: WorkflowActor,
    id: string,
    target: RunTarget,
    waitSeconds: number,
  ) {
    const found = yield* accessOf(store, actor, id);

    const deadline =
      (yield* Clock.currentTimeMillis) +
      Math.min(Math.max(waitSeconds, 0), MAX_WAIT_SECONDS) * 1000;

    const read = Effect.fnUntraced(function* () {
      if ("runId" in target) return yield* runOf(found, target.runId);

      const latest = yield* store.latestRun(id, target.preview);

      if (!latest) return yield* new NotFound({ message: "No run yet" });

      return latest;
    });

    let row = yield* read();

    for (;;) {
      const left = deadline - (yield* Clock.currentTimeMillis);

      if (FINISHED.has(row.status) || left <= 0) break;

      yield* Effect.sleep(Duration.millis(Math.min(1000, left)));
      row = yield* read();
    }

    return agentRunView(row, yield* store.steps(row.id), yield* store.items(row.id));
  }, dieOnStoreError);

  const subjectRuns = Effect.fn("Workflows.subjectRuns")(function* (
    actor: WorkflowActor,
    kind: string,
    subjectId: string,
  ) {
    const { workspaceId } = yield* memberOf(store, actor);
    const runs = yield* store.subjectRuns(workspaceId, kind, subjectId, 100);

    return runs.map((entry) => ({
      id: entry.id,
      workflowId: entry.workflowId,
      workflowName: entry.workflowName,
      status: entry.status,
      triggerType: entry.triggerType,
      error: entry.error,
      skippedReason: entry.skippedReason,
      createdAt: entry.createdAt.toISOString(),
      finishedAt: iso(entry.finishedAt),
    }));
  }, dieOnStoreError);

  return { run, preview, cancelRun, runDetail, agentRun, subjectRuns };
}
