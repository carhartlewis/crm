import { Clock, Effect } from "effect";
import { live, finishedTime, newer, created, type MemoryState } from "./memory-state.ts";
import type { CreatedRun, VersionRow } from "./rows.ts";
import type { WorkflowStoreService } from "../workflow-store.ts";
import { definitionJson } from "./definition-json.ts";

/** Events, schedules, retention and runs in memory, with the Postgres store's rules. */
export function memoryRunStore(
  state: MemoryState,
): Pick<
  WorkflowStoreService,
  | "recordEvents"
  | "claimSchedules"
  | "insertRun"
  | "pruneRuns"
  | "prunePreviewVersions"
  | "run"
  | "claimRun"
  | "updateRun"
  | "workflow"
  | "version"
  | "insertPreviewVersion"
> {
  const {
    workflows,
    versions,
    triggers,
    outbox,
    runs,
    versionCreatedAt,
    id,
    insert,
    engineRun,
    deleteRun,
  } = state;

  return {
    recordEvents: (list) =>
      Effect.sync(() => {
        outbox.insert(
          list.map((event) => ({
            ...event,
            id: id("wfe"),
            payload: {},
            dedupeKey: null,
            depth: 0,
            causeEventId: null,
          })),
        );
      }),

    claimSchedules: (at, limit, plan) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const due = [...triggers.values()]
          .filter(
            (trigger) =>
              trigger.enabled &&
              trigger.type === "schedule" &&
              trigger.nextRunAt !== null &&
              trigger.nextRunAt.getTime() <= at.getTime(),
          )
          .slice(0, limit);

        const made: CreatedRun[] = [];

        for (const trigger of due) {
          const workflow = workflows.get(trigger.workflowId);

          if (!workflow) continue;

          const version = workflow.activeVersionId
            ? (versions.get(workflow.activeVersionId) ?? null)
            : null;

          const { run, nextRunAt } = plan(trigger, workflow, version);

          if (
            run &&
            ![...runs.values()].some(
              (existing) =>
                existing.triggerId === run.triggerId &&
                existing.scheduledSlot?.getTime() === run.scheduledSlot?.getTime(),
            )
          )
            made.push(created(insert(run, now)));

          triggers.set(trigger.id, { ...trigger, nextRunAt });
        }

        return made;
      }),

    insertRun: (run) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const same = [...runs.values()].find(
          (existing) =>
            existing.workflowId === run.workflowId &&
            ((run.requestKey !== null && existing.requestKey === run.requestKey) ||
              (run.dedupeKey !== null &&
                existing.dedupeKey === run.dedupeKey &&
                live(existing.status))),
        );

        if (same) return { kind: "existing", run: created(same) };

        return { kind: "created", run: insert(run, now) };
      }),

    pruneRuns: (before, after, limit, window) =>
      Effect.sync(() => {
        const from = after === null ? Number.NEGATIVE_INFINITY : Date.parse(after);

        const scanned = [...runs.values()]
          .filter((run) => {
            const finished = run.finishedAt?.getTime();

            return (
              (run.status === "succeeded" ||
                run.status === "failed" ||
                run.status === "canceled") &&
              finished !== undefined &&
              finished < before.getTime() &&
              finished > from
            );
          })
          .toSorted((a, b) => finishedTime(a) - finishedTime(b))
          .slice(0, window);

        const candidates = scanned.filter(
          (run) =>
            run.subjectId === null ||
            run.triggerType === "preview" ||
            [...runs.values()].some(
              (other) =>
                other.workflowId === run.workflowId &&
                other.subjectKind === run.subjectKind &&
                other.subjectId === run.subjectId &&
                other.triggerType !== "preview" &&
                newer(other, run),
            ),
        );

        const doomed = candidates.slice(0, limit);

        for (const run of doomed) deleteRun(run.id);

        const last =
          candidates.length > limit
            ? doomed.at(-1)
            : scanned.length < window
              ? undefined
              : scanned.at(-1);

        return {
          deleted: doomed.length,
          scanned: scanned.length,
          cursor: last ? new Date(finishedTime(last)).toISOString() : null,
        };
      }),

    prunePreviewVersions: (before, limit) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const doomed = [...versions.values()]
          .filter(
            (version) =>
              version.source === "preview" &&
              (versionCreatedAt.get(version.id) ?? now) < before.getTime() &&
              ![...workflows.values()].some((w) => w.activeVersionId === version.id) &&
              ![...runs.values()].some((run) => run.versionId === version.id && live(run.status)),
          )
          .slice(0, limit);

        for (const version of doomed) {
          versions.delete(version.id);

          for (const run of runs.values()) if (run.versionId === version.id) deleteRun(run.id);
        }

        return doomed.length;
      }),

    run: (runId) => Effect.sync(() => runs.get(runId) ?? null),

    claimRun: (runId) =>
      Effect.sync(() => {
        const run = runs.get(runId);

        if (!run || (run.status !== "queued" && run.status !== "waiting") || !engineRun(run.id))
          return null;

        runs.set(runId, { ...run, status: "running" });

        return run;
      }),

    updateRun: (runId, patch, from) =>
      Effect.sync(() => {
        const run = runs.get(runId);

        if (!run || !from.includes(run.status)) return false;

        runs.set(runId, { ...run, ...patch });

        return true;
      }),

    workflow: (workflowId) => Effect.sync(() => workflows.get(workflowId) ?? null),

    version: (versionId) => Effect.sync(() => versions.get(versionId) ?? null),

    insertPreviewVersion: (workflow, definition, startedBy, versionId) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const revision = Math.max(
          0,
          ...[...versions.values()].flatMap((v) =>
            v.workflowId === workflow.id ? [v.revision] : [],
          ),
        );

        const row: VersionRow = {
          id: versionId,
          workspaceId: workflow.workspaceId,
          workflowId: workflow.id,
          revision: revision + 1,
          definition: definitionJson(definition),
          source: "preview",
          publishedBy: startedBy,
        };

        versions.set(row.id, row);
        versionCreatedAt.set(row.id, now);

        return row;
      }),
  };
}
