import type { MemoryRunSink } from "../hub/hub-store-memory.ts";
import {
  created,
  live,
  type MemoryStoreOptions,
  memoryState,
  stepKey,
  type StoredWorkflow,
} from "./store/memory-state.ts";
import { memoryPresetStore } from "./store/memory-presets.ts";
import { memoryReaperStore } from "./store/memory-reaper.ts";
import { memoryRunStore } from "./store/memory-runs.ts";
import { memoryStepStore } from "./store/memory-steps.ts";
import type {
  TriggerRow,
  VersionRow,
  WorkflowRow,
  WorkflowStoreService,
} from "./workflow-store.ts";

/**
 * An in-memory `WorkflowStore` with the Postgres store's rules (unique keys, conditional
 * updates, the live dedupe index), for tests: provide `.store` with
 * `Layer.succeed(WorkflowStore, memory.store)`. Each method runs as if in one transaction, and the
 * ones that stamp a time read the Effect `Clock`.
 */
export function createMemoryWorkflowStore(options: MemoryStoreOptions = {}) {
  const state = memoryState(options);
  const { now, members, workflows, versions, triggers, outbox, runs, steps, items } = state;
  const { enrichment, versionCreatedAt, records, insert, deleteRun } = state;

  const store: WorkflowStoreService = {
    ...memoryRunStore(state),
    ...memoryStepStore(state),
    ...memoryReaperStore(state),
    ...memoryPresetStore(state),
  };

  /** What a hub claim plans runs from and inserts them through (`createMemoryHubStore`). */
  const runSink: MemoryRunSink = {
    listening: (workspaceId) =>
      [...triggers.values()]
        .filter((trigger) => trigger.workspaceId === workspaceId && trigger.type === "event")
        .flatMap((trigger) => {
          const workflow = workflows.get(trigger.workflowId);

          // A check's workflow runs only through its deliveries (ADR 0057).
          return workflow && !workflow.presetKey?.startsWith("check:")
            ? [
                {
                  trigger,
                  workflow,
                  version: workflow.activeVersionId
                    ? (versions.get(workflow.activeVersionId) ?? null)
                    : null,
                },
              ]
            : [];
        }),
    insert: (run) => {
      const clash = [...runs.values()].some(
        (existing) =>
          (existing.eventId === run.eventId && existing.triggerId === run.triggerId) ||
          // The live dedupe index: one live run per key.
          (run.dedupeKey !== null &&
            existing.workflowId === run.workflowId &&
            existing.dedupeKey === run.dedupeKey &&
            live(existing.status)),
      );

      return clash ? null : created(insert(run, now()));
    },
    check: (workspaceId, listener) => {
      const workflow = [...workflows.values()].find(
        (row) =>
          row.workspaceId === workspaceId &&
          row.presetKey === `check:${listener}` &&
          row.status !== "archived",
      );

      if (!workflow) return null;

      return {
        workflow,
        version: workflow.activeVersionId ? (versions.get(workflow.activeVersionId) ?? null) : null,
        triggers: [...triggers.values()].filter(
          (trigger) =>
            trigger.workflowId === workflow.id && trigger.type === "event" && trigger.enabled,
        ),
      };
    },
    run: (runId) => runs.get(runId) ?? null,
    patchRun: (runId, patch) => {
      const run = runs.get(runId);

      if (run) runs.set(runId, { ...run, ...patch });
    },
    steps: (runId) => [...steps.values()].filter((step) => step.runId === runId),
    patchStep: (runId, nodeKey, patch) => {
      const step = steps.get(stepKey(runId, nodeKey));

      if (step) steps.set(stepKey(runId, nodeKey), { ...step, ...patch });
    },
    deleteRun,
  };

  return {
    store,
    outbox,
    runSink,
    /** Test setup and reads. */
    addWorkflow: (row: WorkflowRow & Partial<Pick<StoredWorkflow, "name" | "description">>) =>
      workflows.set(row.id, { name: "", description: "", ...row }),
    addVersion: (row: VersionRow, createdAt = now()) => {
      versions.set(row.id, row);
      versionCreatedAt.set(row.id, createdAt);
    },
    addTrigger: (row: TriggerRow) => triggers.set(row.id, row),
    addRecord: (
      kind: "company" | "contact",
      recordId: string,
      workspaceId: string,
      createdAt = new Date(now()),
    ) => records.set(recordId, { kind, workspaceId, createdAt }),
    addMember: (pair: string) => members.add(pair),
    removeMember: (pair: string) => members.delete(pair),
    patchWorkflow: (workflowId: string, patch: Partial<WorkflowRow>) => {
      const row = workflows.get(workflowId);

      if (row) workflows.set(workflowId, { ...row, ...patch });
    },
    workflows: () => [...workflows.values()],
    versions: () => [...versions.values()],
    triggerRows: () => [...triggers.values()],
    runs: () => [...runs.values()],
    events: () => outbox.rows(),
    stepOf: (runId: string, nodeKey: string) => steps.get(stepKey(runId, nodeKey)) ?? null,
    itemsOf: (runId: string, nodeKey: string) =>
      [...items.values()].filter((item) => item.runId === runId && item.nodeKey === nodeKey),
    enrichmentOf: (kind: string, recordId: string) => enrichment.get(`${kind}:${recordId}`) ?? null,
    setEnrichmentRow: (kind: string, recordId: string, status: string) =>
      enrichment.set(`${kind}:${recordId}`, { status, error: null }),
  };
}
