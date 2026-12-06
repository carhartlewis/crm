import { Effect } from "effect";
import { stepKey, itemKey, live, type MemoryState } from "./memory-state.ts";
import type { WorkflowStoreService } from "../workflow-store.ts";

/** Steps, items, workflow counters, people and the research mirror in memory. */
export function memoryStepStore(
  state: MemoryState,
): Pick<
  WorkflowStoreService,
  | "steps"
  | "updateStep"
  | "items"
  | "insertItems"
  | "updateItem"
  | "cancelPendingItems"
  | "cancelRun"
  | "countRun"
  | "suspendWorkflow"
  | "hasLiveRun"
  | "presetWorkflow"
  | "isMember"
  | "workspaceOwner"
  | "user"
  | "setEnrichment"
> {
  const { users, members, workflows, runs, steps, items, enrichment, records, nextTxid } = state;

  return {
    steps: (runId) => Effect.sync(() => [...steps.values()].filter((step) => step.runId === runId)),

    updateStep: (runId, nodeKey, patch, from) =>
      Effect.sync(() => {
        const step = steps.get(stepKey(runId, nodeKey));

        if (!step || (from && !from.includes(step.status))) return false;

        steps.set(stepKey(runId, nodeKey), { ...step, ...patch });

        return true;
      }),

    items: (runId, nodeKey) =>
      Effect.sync(() =>
        [...items.values()]
          .filter((item) => item.runId === runId && item.nodeKey === nodeKey)
          .toSorted((a, b) => a.index - b.index),
      ),

    insertItems: (run, nodeKey, batches) =>
      Effect.sync(() => {
        batches.forEach((batch, index) => {
          const key = itemKey(run.id, nodeKey, index);

          if (items.has(key)) return;

          items.set(key, {
            id: batch.id,
            runId: run.id,
            nodeKey,
            index,
            items: batch.items,
            status: "pending",
            output: null,
            error: null,
            attempt: 0,
            eveSessionId: null,
            leaseUntil: null,
            startedAt: null,
            finishedAt: null,
          });
        });
      }),

    updateItem: (runId, nodeKey, index, patch, from) =>
      Effect.sync(() => {
        const item = items.get(itemKey(runId, nodeKey, index));

        if (!item || (from && !from.includes(item.status))) return false;

        items.set(itemKey(runId, nodeKey, index), { ...item, ...patch });

        return true;
      }),

    cancelPendingItems: (runId) =>
      Effect.sync(() => {
        for (const [key, item] of items)
          if (item.runId === runId && item.status === "pending")
            items.set(key, { ...item, status: "canceled" });
      }),

    cancelRun: (runId, finishedAt) =>
      Effect.sync(() => {
        const run = runs.get(runId);

        if (
          !run ||
          run.driver !== "engine" ||
          !["queued", "running", "waiting"].includes(run.status)
        )
          return null;

        runs.set(runId, { ...run, status: "canceled", finishedAt });

        for (const [key, item] of items)
          if (item.runId === runId && item.status === "pending")
            items.set(key, { ...item, status: "canceled" });

        return { txid: nextTxid() };
      }),

    countRun: (workflowId, failed) =>
      Effect.sync(() => {
        const workflow = workflows.get(workflowId);

        if (!workflow) return 0;

        const consecutiveFailures = failed ? workflow.consecutiveFailures + 1 : 0;

        workflows.set(workflowId, { ...workflow, consecutiveFailures });

        return consecutiveFailures;
      }),

    suspendWorkflow: (workflowId, reason) =>
      Effect.sync(() => {
        const workflow = workflows.get(workflowId);

        if (workflow) workflows.set(workflowId, { ...workflow, suspendedReason: reason });
      }),

    hasLiveRun: (workspaceId, workflowId, subjectKind, subjectId) =>
      Effect.sync(() =>
        [...runs.values()].some(
          (run) =>
            run.workspaceId === workspaceId &&
            run.workflowId === workflowId &&
            run.subjectKind === subjectKind &&
            run.subjectId === subjectId &&
            live(run.status),
        ),
      ),

    presetWorkflow: (workspaceId, presetKey) =>
      Effect.sync(
        () =>
          [...workflows.values()].find(
            (w) => w.workspaceId === workspaceId && w.presetKey === presetKey,
          ) ?? null,
      ),

    isMember: (workspaceId, userId) => Effect.sync(() => members.has(`${workspaceId}:${userId}`)),

    workspaceOwner: (workspaceId) =>
      Effect.sync(() => {
        for (const pair of members) {
          const [workspace, user] = pair.split(":");

          if (workspace === workspaceId && user) return user;
        }

        return null;
      }),

    user: (userId) =>
      Effect.sync(() => users?.[userId] ?? { name: userId, email: `${userId}@example.com` }),

    setEnrichment: (kind, workspaceId, recordId, status, error) =>
      Effect.sync(() => {
        if (records.get(recordId)?.workspaceId === workspaceId || !records.has(recordId))
          enrichment.set(`${kind}:${recordId}`, { status, error });
      }),
  };
}
