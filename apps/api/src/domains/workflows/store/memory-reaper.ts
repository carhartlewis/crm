import { Effect } from "effect";
import type { MemoryState } from "./memory-state.ts";
import type { WorkflowStoreService } from "../workflow-store.ts";

/** The reaper's reads in memory: leases, stalled steps, idle waits and open records. */
export function memoryReaperStore(
  state: MemoryState,
): Pick<
  WorkflowStoreService,
  | "expiredLeases"
  | "liveRuns"
  | "stalledSteps"
  | "idleWaits"
  | "pendingRecords"
  | "unresearchedRecords"
  | "staleRecords"
> {
  const {
    steps,
    items,
    records,
    runs,
    enrichment,
    engineRun,
    openRecords,
    researchWorkflow,
    liveResearch,
  } = state;

  return {
    expiredLeases: (at) =>
      Effect.sync(() => [
        ...[...steps.values()].flatMap((step) => {
          const run = runs.get(step.runId);

          return step.status === "waiting" &&
            step.leaseUntil !== null &&
            step.leaseUntil.getTime() < at.getTime() &&
            step.eveSessionId &&
            run?.driver === "engine"
            ? [
                {
                  runId: step.runId,
                  workspaceId: run.workspaceId,
                  nodeKey: step.nodeKey,
                  itemIndex: null,
                  sessionId: step.eveSessionId,
                },
              ]
            : [];
        }),
        ...[...items.values()].flatMap((item) => {
          const run = runs.get(item.runId);

          return item.status === "waiting" &&
            item.leaseUntil !== null &&
            item.leaseUntil.getTime() < at.getTime() &&
            item.eveSessionId &&
            run?.driver === "engine"
            ? [
                {
                  runId: item.runId,
                  workspaceId: run.workspaceId,
                  nodeKey: item.nodeKey,
                  itemIndex: item.index,
                  sessionId: item.eveSessionId,
                },
              ]
            : [];
        }),
      ]),

    liveRuns: (statuses, before, limit) =>
      Effect.sync(() =>
        [...runs.values()]
          .filter(
            (run) =>
              run.driver === "engine" &&
              statuses.includes(run.status) &&
              run.createdAt.getTime() < before.getTime(),
          )
          .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
          .slice(0, limit),
      ),

    stalledSteps: (before) => {
      const stalled = (row: {
        runId: string;
        status: string;
        eveSessionId: string | null;
        startedAt: Date | null;
      }) =>
        engineRun(row.runId) &&
        row.status === "running" &&
        row.eveSessionId === null &&
        row.startedAt !== null &&
        row.startedAt.getTime() < before.getTime();

      return Effect.sync(() => [
        ...[...steps.values()].flatMap((step) =>
          stalled(step) ? [{ runId: step.runId, nodeKey: step.nodeKey, itemIndex: null }] : [],
        ),
        ...[...items.values()].flatMap((item) =>
          stalled(item)
            ? [{ runId: item.runId, nodeKey: item.nodeKey, itemIndex: item.index }]
            : [],
        ),
      ]);
    },

    idleWaits: (at, before) => {
      const later = (time: Date | null) => time !== null && time.getTime() > at.getTime();

      return Effect.sync(() =>
        [...runs.values()].flatMap((run) => {
          if (
            run.driver !== "engine" ||
            run.status !== "waiting" ||
            run.createdAt.getTime() >= before.getTime()
          )
            return [];

          const wakes =
            [...steps.values()].some(
              (step) =>
                step.runId === run.id &&
                step.status === "waiting" &&
                (later(step.resumeAt) || later(step.leaseUntil)),
            ) ||
            [...items.values()].some(
              (item) =>
                item.runId === run.id &&
                (item.status === "running" || item.status === "waiting") &&
                later(item.leaseUntil),
            );

          return wakes ? [] : [run.id];
        }),
      );
    },

    pendingRecords: (limit, after) =>
      Effect.sync(() =>
        openRecords()
          .filter(
            (record) =>
              !after ||
              record.createdAt.getTime() > after.createdAt.getTime() ||
              (record.createdAt.getTime() === after.createdAt.getTime() && record.id > after.id),
          )
          .filter((record) => !liveResearch(record))
          .slice(0, limit),
      ),

    unresearchedRecords: (workspaceId, kind, limit) =>
      Effect.sync(() =>
        [...records.entries()]
          .filter(([recordId, record]) => {
            const status = enrichment.get(`${record.kind}:${recordId}`)?.status ?? "pending";

            return (
              record.workspaceId === workspaceId &&
              record.kind === kind &&
              status === "pending" &&
              ![...runs.values()].some(
                (run) =>
                  run.workflowId === researchWorkflow(record)?.id &&
                  run.subjectKind === kind &&
                  run.subjectId === recordId,
              )
            );
          })
          .slice(0, limit)
          .map(([recordId, record]) => ({
            kind: record.kind,
            id: recordId,
            workspaceId: record.workspaceId,
            createdAt: record.createdAt,
          })),
      ),

    staleRecords: (before, limit) =>
      Effect.sync(() =>
        openRecords()
          .filter(
            (record) => record.createdAt.getTime() < before.getTime() && !liveResearch(record),
          )
          .slice(0, limit)
          .map((record) => {
            const workflow = researchWorkflow(record);

            const last = [...runs.values()]
              .filter(
                (run) =>
                  run.workflowId === workflow?.id &&
                  run.subjectKind === record.kind &&
                  run.subjectId === record.id,
              )
              .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];

            return {
              kind: record.kind,
              id: record.id,
              workspaceId: record.workspaceId,
              createdAt: record.createdAt,
              lastRun: last
                ? {
                    id: last.id,
                    status: last.status,
                    skippedReason: last.skippedReason,
                    error: last.error,
                  }
                : null,
            };
          }),
      ),
  };
}
