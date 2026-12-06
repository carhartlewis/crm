import type { JsonValue } from "@comp/workflows/json";
import type { TriggerConfig } from "@comp/workflows/presets";
import { createMemoryOutbox, type MemoryOutbox } from "../../hub/hub-store-memory.ts";
import type {
  CreatedRun,
  ItemRow,
  NewRun,
  RunRow,
  StepRow,
  TriggerRow,
  VersionRow,
  WorkflowRow,
} from "./rows.ts";

/** A workflow row as the memory store keeps it: with its name and description, as Postgres. */
export type StoredWorkflow = WorkflowRow & {
  readonly name: string;
  readonly description: string;
};

export interface MemoryStoreOptions {
  /**
   * The time of the sync paths the memory hub store calls (`runSink`, the shared `outbox`) and
   * the setup helpers' default times; `() => 0` by default. The store's own methods read the
   * Effect `Clock`.
   */
  readonly now?: () => number;
  /** `workspaceId:userId` pairs; an owner is listed first. */
  readonly members?: Iterable<string>;
  readonly users?: Readonly<Record<string, { name: string; email: string }>>;
  /** The outbox the memory hub store claims from; one of its own by default. */
  readonly outbox?: MemoryOutbox;
  /** Provisioning marks, shared between stores to stand for one Redis; its own by default. */
  readonly marks?: Map<string, string>;
}

/** A trigger config as stored JSON. */
export function configJson(config: TriggerConfig): JsonValue {
  const json: JsonValue = JSON.parse(JSON.stringify(config));

  return json;
}

export const stepKey = (runId: string, nodeKey: string) => `${runId}:${nodeKey}`;

export const itemKey = (runId: string, nodeKey: string, index: number) =>
  `${runId}:${nodeKey}:${index}`;

export const live = (status: string) =>
  status === "queued" || status === "running" || status === "waiting";

/** When a run finished, for sorting runs that have a finish time. */
export const finishedTime = (run: RunRow) => (run.finishedAt ?? run.createdAt).getTime();

/** Whether `a` was made after `b` (by id when at the same time). */
export const newer = (a: RunRow, b: RunRow) =>
  a.createdAt.getTime() > b.createdAt.getTime() ||
  (a.createdAt.getTime() === b.createdAt.getTime() && a.id > b.id);

export const created = (run: RunRow): CreatedRun => ({
  id: run.id,
  workspaceId: run.workspaceId,
  workflowId: run.workflowId,
  eventId: run.eventId,
});

/** The memory store's tables and the rules its methods share. */
export function memoryState(options: MemoryStoreOptions) {
  const now = options.now ?? (() => 0);
  const members = new Set(options.members ?? []);
  const workflows = new Map<string, StoredWorkflow>();
  const versions = new Map<string, VersionRow>();
  const triggers = new Map<string, TriggerRow>();
  const outbox = options.outbox ?? createMemoryOutbox(now);
  const runs = new Map<string, RunRow>();
  const steps = new Map<string, StepRow>();
  const items = new Map<string, ItemRow>();
  const enrichment = new Map<string, { status: string; error: string | null }>();
  const marks = options.marks ?? new Map<string, string>();
  /** When each preview version was made (the rows leave `created_at` out). */
  const versionCreatedAt = new Map<string, number>();

  const records = new Map<
    string,
    { kind: "company" | "contact"; workspaceId: string; createdAt: Date }
  >();

  let sequence = 0;
  let txids = 0;

  const id = (prefix: string) => `${prefix}_${(sequence += 1).toString().padStart(6, "0")}`;

  const nextTxid = () => (txids += 1);

  /** Inserts a run made at `at`, with a `pending` row per step. */
  const insert = (run: NewRun, at: number): RunRow => {
    const row: RunRow = {
      id: run.id,
      workspaceId: run.workspaceId,
      workflowId: run.workflowId,
      versionId: run.versionId,
      triggerType: run.triggerType,
      eventId: run.eventId,
      triggerId: run.triggerId,
      scheduledSlot: run.scheduledSlot,
      requestKey: run.requestKey,
      dedupeKey: run.dedupeKey,
      input: run.input,
      subjectKind: run.subjectKind,
      subjectId: run.subjectId,
      status: "queued",
      skippedReason: null,
      error: null,
      startedBy: run.startedBy,
      actsAs: run.actsAs,
      driver: run.driver ?? "engine",
      createdAt: new Date(at),
      startedAt: null,
      finishedAt: null,
    };

    runs.set(row.id, row);

    for (const step of run.steps)
      steps.set(stepKey(row.id, step.nodeKey), {
        id: step.id,
        runId: row.id,
        nodeKey: step.nodeKey,
        nodeName: step.nodeName,
        status: "pending",
        output: null,
        error: null,
        wouldDo: null,
        log: null,
        attempt: 0,
        resumeAt: null,
        resumeState: null,
        eveSessionId: null,
        leaseUntil: null,
        startedAt: null,
        finishedAt: null,
      });

    return row;
  };

  /** Whether the engine moves the run: its store reads only `driver = 'engine'` (ADR 0057). */
  const engineRun = (runId: string) => runs.get(runId)?.driver === "engine";

  /** Deletes a run with its steps and items, as the foreign keys cascade. */
  const deleteRun = (runId: string) => {
    runs.delete(runId);

    for (const [key, step] of steps) if (step.runId === runId) steps.delete(key);

    for (const [key, item] of items) if (item.runId === runId) items.delete(key);
  };

  /** Open records (`pending` or `running`), oldest first. */
  const openRecords = () =>
    [...records.entries()]
      .flatMap(([recordId, record]) => {
        const status = enrichment.get(`${record.kind}:${recordId}`)?.status ?? "pending";

        return status === "pending" || status === "running"
          ? [
              {
                kind: record.kind,
                id: recordId,
                workspaceId: record.workspaceId,
                createdAt: record.createdAt,
              },
            ]
          : [];
      })
      .toSorted(
        (a, b) =>
          a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );

  const researchWorkflow = (record: { kind: string; workspaceId: string }) =>
    [...workflows.values()].find(
      (w) => w.workspaceId === record.workspaceId && w.presetKey === `research-${record.kind}`,
    );

  const liveResearch = (record: { kind: string; id: string; workspaceId: string }) => {
    const workflow = researchWorkflow(record);

    return [...runs.values()].some(
      (run) =>
        run.workflowId === workflow?.id &&
        run.subjectKind === record.kind &&
        run.subjectId === record.id &&
        live(run.status),
    );
  };

  return {
    now,
    users: options.users,
    members,
    workflows,
    versions,
    triggers,
    outbox,
    runs,
    steps,
    items,
    enrichment,
    marks,
    versionCreatedAt,
    records,
    id,
    nextTxid,
    insert,
    engineRun,
    deleteRun,
    openRecords,
    researchWorkflow,
    liveResearch,
  };
}

export type MemoryState = ReturnType<typeof memoryState>;
