import { enrichmentStatusOf, enrichmentStatusWithoutRun } from "@comp/workflows/enrichment";
import { Clock, Effect } from "effect";
import {
  type PendingRecord,
  type StaleRecord,
  type WorkflowRow,
  WorkflowStore,
} from "../workflow-store.ts";
import { type EngineCall, engineKv, recover } from "./context.ts";
import { CUTOVER_MARK, CUTOVER_PAGE, PROVISION_MARK_SECONDS, RECONCILE_LIMIT } from "./keys.ts";
import { isFinished } from "./rules.ts";
import { createRun, requestProvision, runTarget } from "./runs.ts";
import type { RunRefusal, RunTarget } from "./types.ts";

/** Research as system workflows (spec 10): the reaper's reconcile and the one-off cut-over. */

/** A successful read kept by key; a read that fails is not kept, so the next call reads again. */
const once = <A, E, R>(
  cache: Map<string, { readonly value: A }>,
  key: string,
  load: () => Effect.Effect<A, E, R>,
) => {
  const kept = cache.get(key);

  return kept
    ? Effect.succeed(kept.value)
    : load().pipe(Effect.tap((value) => Effect.sync(() => cache.set(key, { value }))));
};

/**
 * The research workflows and their versions for one loop over records: read once per workspace
 * and kind, not once per record.
 */
const researchTargets = Effect.fnUntraced(function* () {
  const store = yield* WorkflowStore;
  const workflows = new Map<string, { readonly value: WorkflowRow | null }>();
  const targets = new Map<string, { readonly value: RunTarget | RunRefusal }>();

  return {
    workflow: (workspaceId: string, kind: PendingRecord["kind"]) =>
      once(workflows, `${workspaceId}:${kind}`, () =>
        store.presetWorkflow(workspaceId, `research-${kind}`),
      ),
    target: (workflow: WorkflowRow) =>
      once(targets, workflow.id, () => runTarget(workflow, { kind: "manual", startedBy: null })),
  };
});

type ResearchTargets = Effect.Success<ReturnType<typeof researchTargets>>;

/**
 * A manual run of the record's research workflow. The record is `skipped` when its workflow is
 * missing or refuses the run, and also when it is paused or suspended if `onlyActive`.
 */
const startResearch = Effect.fnUntraced(function* (
  record: PendingRecord,
  requestKey: string,
  onlyActive: boolean,
  targets: ResearchTargets,
): EngineCall<"started" | "existing" | "skipped"> {
  const store = yield* WorkflowStore;
  const workflow = yield* targets.workflow(record.workspaceId, record.kind);

  if (!workflow || (onlyActive && enrichmentStatusWithoutRun(workflow) !== null)) {
    yield* store.setEnrichment(record.kind, record.workspaceId, record.id, "skipped", null);

    return "skipped";
  }

  const target = yield* targets.target(workflow);

  const result = target.ok
    ? yield* createRun(
        {
          workspaceId: record.workspaceId,
          workflowId: workflow.id,
          kind: "manual",
          input: { [`${record.kind}_id`]: record.id },
          subject: { kind: record.kind, id: record.id },
          requestKey,
          startedBy: null,
        },
        target,
      )
    : target;

  if (!result.ok) {
    yield* store.setEnrichment(record.kind, record.workspaceId, record.id, "skipped", null);

    return "skipped";
  }

  return result.existing ? "existing" : "started";
});

const reconcileRecord = Effect.fnUntraced(function* (
  record: StaleRecord,
  targets: ResearchTargets,
) {
  const store = yield* WorkflowStore;

  if (record.lastRun && isFinished(record.lastRun.status)) {
    const status = enrichmentStatusOf(record.lastRun);

    yield* store.setEnrichment(
      record.kind,
      record.workspaceId,
      record.id,
      status.status,
      status.error,
    );

    return true;
  }

  // No research workflow yet: provisioning researches the record once it makes one.
  if (
    !(yield* targets.workflow(record.workspaceId, record.kind)) &&
    (yield* requestProvision(record.workspaceId))
  )
    return false;

  const now = yield* Clock.currentTimeMillis;

  return (
    (yield* startResearch(record, `reconcile:${record.id}:${now.toString(36)}`, true, targets)) !==
    "existing"
  );
});

/**
 * Companies and contacts still `pending` or `running` with no live research run: a final
 * mirror was lost, a dispatch failed half-way, or a job was lost. A record whose research
 * already ran takes that run's status; one that never had a run gets one now.
 */
export const reconcileRecords = Effect.fnUntraced(function* (before: Date) {
  const store = yield* WorkflowStore;
  let fixed = 0;
  const targets = yield* researchTargets();

  for (const record of yield* store.staleRecords(before, RECONCILE_LIMIT)) {
    const done = yield* reconcileRecord(record, targets).pipe(
      recover(`workflows: reconciling ${record.kind} ${record.id} failed`, Effect.succeed(false)),
    );

    if (done) fixed += 1;
  }

  return fixed;
});

/**
 * The cut-over (spec 10), once: companies and contacts still `pending` or `running` from the old
 * research queue get a manual run of their workspace's research workflow. Provisioning is the
 * hub's (`workflow-provision.ts`, ADR 0057).
 */
export const cutOver = Effect.fnUntraced(function* () {
  const store = yield* WorkflowStore;
  const kv = yield* engineKv;

  if (yield* kv.get(CUTOVER_MARK)) return 0;

  let started = 0;
  let after: { readonly createdAt: Date; readonly id: string } | null = null;

  // Page by page until a page comes back short; the mark is set only after the last page.
  for (;;) {
    const page: readonly PendingRecord[] = yield* store.pendingRecords(CUTOVER_PAGE, after);
    // Read again for each page, so a long cut-over sees changes to the workflows.
    const targets = yield* researchTargets();

    for (const record of page) {
      const outcome = yield* startResearch(record, `cutover:${record.id}`, false, targets).pipe(
        recover(`workflows: cut-over for ${record.kind} ${record.id} failed`, Effect.succeed(null)),
      );

      if (outcome === "started") started += 1;
    }

    const last = page.at(-1);

    if (!last || page.length < CUTOVER_PAGE) break;

    after = { createdAt: last.createdAt, id: last.id };
  }

  yield* kv.set(CUTOVER_MARK, "1", PROVISION_MARK_SECONDS * 12);

  return started;
});
