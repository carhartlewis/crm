import type { JsonValue } from "@comp/workflows/json";
import type { TriggerConfig } from "@comp/workflows/presets";
import type { StoredTrigger } from "@comp/workflows/presets";
import type {
  CreatedRun,
  ItemRow,
  RunRow,
  StepRow,
  TriggerRow,
  VersionRow,
  WorkflowRow,
  WorkflowStore,
} from "./workflow-store.ts";
import { definitionJson } from "./workflow-store.ts";
import {
  createMemoryOutbox,
  type MemoryOutbox,
  type MemoryRunSink,
} from "./hub/hub-store-memory.ts";

/** A workflow row as the memory store keeps it: with its name and description, as Postgres. */
type StoredWorkflow = WorkflowRow & { readonly name: string; readonly description: string };

/** A trigger config as stored JSON. */
function configJson(config: TriggerConfig): JsonValue {
  const json: JsonValue = JSON.parse(JSON.stringify(config));

  return json;
}

const stepKey = (runId: string, nodeKey: string) => `${runId}:${nodeKey}`;

const itemKey = (runId: string, nodeKey: string, index: number) => `${runId}:${nodeKey}:${index}`;

const live = (status: string) =>
  status === "queued" || status === "running" || status === "waiting";

/** When a run finished, for sorting runs that have a finish time. */
const finishedTime = (run: RunRow) => (run.finishedAt ?? run.createdAt).getTime();

/** Whether `a` was made after `b` (by id when at the same time). */
const newer = (a: RunRow, b: RunRow) =>
  a.createdAt.getTime() > b.createdAt.getTime() ||
  (a.createdAt.getTime() === b.createdAt.getTime() && a.id > b.id);

const created = (run: RunRow): CreatedRun => ({
  id: run.id,
  workspaceId: run.workspaceId,
  workflowId: run.workflowId,
  eventId: run.eventId,
});

/**
 * An in-memory `WorkflowStore` with the Postgres store's rules (unique keys, conditional
 * updates, the live dedupe index), for engine tests. Each method runs as if in one transaction.
 */
export function createMemoryWorkflowStore(options: {
  readonly now: () => number;
  /** `workspaceId:userId` pairs; an owner is listed first. */
  readonly members?: Iterable<string>;
  readonly users?: Readonly<Record<string, { name: string; email: string }>>;
  /** The outbox the memory hub store claims from; one of its own by default. */
  readonly outbox?: MemoryOutbox;
}) {
  const { now } = options;
  const members = new Set(options.members ?? []);
  const workflows = new Map<string, StoredWorkflow>();
  const versions = new Map<string, VersionRow>();
  const triggers = new Map<string, TriggerRow>();
  const outbox = options.outbox ?? createMemoryOutbox(now);
  const runs = new Map<string, RunRow>();
  const steps = new Map<string, StepRow>();
  const items = new Map<string, ItemRow>();
  const enrichment = new Map<string, { status: string; error: string | null }>();
  /** When each preview version was made (the rows leave `created_at` out). */
  const versionCreatedAt = new Map<string, number>();

  const records = new Map<
    string,
    { kind: "company" | "contact"; workspaceId: string; createdAt: Date }
  >();

  let sequence = 0;
  let txids = 0;

  const id = (prefix: string) => `${prefix}_${(sequence += 1).toString().padStart(6, "0")}`;

  const insert = (run: Parameters<WorkflowStore["insertRun"]>[0]): RunRow => {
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
      createdAt: new Date(now()),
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

  const store: WorkflowStore = {
    recordEvents: async (list) => {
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
    },
    claimSchedules: async (at, limit, plan) => {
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
          made.push(created(insert(run)));

        triggers.set(trigger.id, { ...trigger, nextRunAt });
      }

      return made;
    },
    insertRun: async (run) => {
      const same = [...runs.values()].find(
        (existing) =>
          existing.workflowId === run.workflowId &&
          ((run.requestKey !== null && existing.requestKey === run.requestKey) ||
            (run.dedupeKey !== null &&
              existing.dedupeKey === run.dedupeKey &&
              live(existing.status))),
      );

      if (same) return { kind: "existing", run: created(same) };

      return { kind: "created", run: insert(run) };
    },
    pruneRuns: async (before, after, limit, window) => {
      const from = after === null ? Number.NEGATIVE_INFINITY : Date.parse(after);

      const scanned = [...runs.values()]
        .filter((run) => {
          const finished = run.finishedAt?.getTime();

          return (
            (run.status === "succeeded" || run.status === "failed" || run.status === "canceled") &&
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
    },
    prunePreviewVersions: async (before, limit) => {
      const doomed = [...versions.values()]
        .filter(
          (version) =>
            version.source === "preview" &&
            (versionCreatedAt.get(version.id) ?? now()) < before.getTime() &&
            ![...workflows.values()].some((w) => w.activeVersionId === version.id) &&
            ![...runs.values()].some((run) => run.versionId === version.id && live(run.status)),
        )
        .slice(0, limit);

      for (const version of doomed) {
        versions.delete(version.id);

        for (const run of runs.values()) if (run.versionId === version.id) deleteRun(run.id);
      }

      return doomed.length;
    },
    run: async (runId) => runs.get(runId) ?? null,
    claimRun: async (runId) => {
      const run = runs.get(runId);

      if (!run || (run.status !== "queued" && run.status !== "waiting") || !engineRun(run.id))
        return null;

      runs.set(runId, { ...run, status: "running" });

      return run;
    },
    updateRun: async (runId, patch, from) => {
      const run = runs.get(runId);

      if (!run || !from.includes(run.status)) return false;

      runs.set(runId, { ...run, ...patch });

      return true;
    },
    workflow: async (workflowId) => workflows.get(workflowId) ?? null,
    version: async (versionId) => versions.get(versionId) ?? null,
    insertPreviewVersion: async (workflow, definition, startedBy, versionId) => {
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
      versionCreatedAt.set(row.id, now());

      return row;
    },
    steps: async (runId) => [...steps.values()].filter((step) => step.runId === runId),
    updateStep: async (runId, nodeKey, patch, from) => {
      const step = steps.get(stepKey(runId, nodeKey));

      if (!step || (from && !from.includes(step.status))) return false;

      steps.set(stepKey(runId, nodeKey), { ...step, ...patch });

      return true;
    },
    items: async (runId, nodeKey) =>
      [...items.values()]
        .filter((item) => item.runId === runId && item.nodeKey === nodeKey)
        .toSorted((a, b) => a.index - b.index),
    insertItems: async (run, nodeKey, batches) => {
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
    },
    updateItem: async (runId, nodeKey, index, patch, from) => {
      const item = items.get(itemKey(runId, nodeKey, index));

      if (!item || (from && !from.includes(item.status))) return false;

      items.set(itemKey(runId, nodeKey, index), { ...item, ...patch });

      return true;
    },
    cancelPendingItems: async (runId) => {
      for (const [key, item] of items)
        if (item.runId === runId && item.status === "pending")
          items.set(key, { ...item, status: "canceled" });
    },
    cancelRun: async (runId, finishedAt) => {
      const run = runs.get(runId);

      if (!run || run.driver !== "engine" || !["queued", "running", "waiting"].includes(run.status))
        return null;

      runs.set(runId, { ...run, status: "canceled", finishedAt });

      for (const [key, item] of items)
        if (item.runId === runId && item.status === "pending")
          items.set(key, { ...item, status: "canceled" });

      txids += 1;

      return { txid: txids };
    },
    countRun: async (workflowId, failed) => {
      const workflow = workflows.get(workflowId);

      if (!workflow) return 0;

      const consecutiveFailures = failed ? workflow.consecutiveFailures + 1 : 0;

      workflows.set(workflowId, { ...workflow, consecutiveFailures });

      return consecutiveFailures;
    },
    suspendWorkflow: async (workflowId, reason) => {
      const workflow = workflows.get(workflowId);

      if (workflow) workflows.set(workflowId, { ...workflow, suspendedReason: reason });
    },
    hasLiveRun: async (workspaceId, workflowId, subjectKind, subjectId) =>
      [...runs.values()].some(
        (run) =>
          run.workspaceId === workspaceId &&
          run.workflowId === workflowId &&
          run.subjectKind === subjectKind &&
          run.subjectId === subjectId &&
          live(run.status),
      ),
    presetWorkflow: async (workspaceId, presetKey) =>
      [...workflows.values()].find(
        (w) => w.workspaceId === workspaceId && w.presetKey === presetKey,
      ) ?? null,
    isMember: async (workspaceId, userId) => members.has(`${workspaceId}:${userId}`),
    workspaceOwner: async (workspaceId) => {
      for (const pair of members) {
        const [workspace, user] = pair.split(":");

        if (workspace === workspaceId && user) return user;
      }

      return null;
    },
    user: async (userId) =>
      options.users?.[userId] ?? { name: userId, email: `${userId}@example.com` },
    setEnrichment: async (kind, workspaceId, recordId, status, error) => {
      if (records.get(recordId)?.workspaceId === workspaceId || !records.has(recordId))
        enrichment.set(`${kind}:${recordId}`, { status, error });
    },
    expiredLeases: async (at) => [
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
    ],
    liveRuns: async (statuses, before, limit) =>
      [...runs.values()]
        .filter(
          (run) =>
            run.driver === "engine" &&
            statuses.includes(run.status) &&
            run.createdAt.getTime() < before.getTime(),
        )
        .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, limit),
    stalledSteps: async (before) => {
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

      return [
        ...[...steps.values()].flatMap((step) =>
          stalled(step) ? [{ runId: step.runId, nodeKey: step.nodeKey, itemIndex: null }] : [],
        ),
        ...[...items.values()].flatMap((item) =>
          stalled(item)
            ? [{ runId: item.runId, nodeKey: item.nodeKey, itemIndex: item.index }]
            : [],
        ),
      ];
    },
    idleWaits: async (at, before) => {
      const later = (time: Date | null) => time !== null && time.getTime() > at.getTime();

      return [...runs.values()].flatMap((run) => {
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
      });
    },
    workspaces: async () => [...new Set([...members].map((pair) => pair.split(":")[0] ?? ""))],
    workspacesWithout: async (presetKey) =>
      [...new Set([...members].map((pair) => pair.split(":")[0] ?? ""))]
        .filter(
          (workspaceId) =>
            ![...workflows.values()].some(
              (w) => w.workspaceId === workspaceId && w.presetKey === presetKey,
            ),
        )
        .toSorted(),
    archivePresetWorkflows: async (presetKeys, workspaceId) => {
      let archived = 0;

      for (const workflow of workflows.values()) {
        if (
          workflow.ownerKind !== "system" ||
          workflow.presetKey === null ||
          !presetKeys.includes(workflow.presetKey) ||
          workflow.status === "archived" ||
          (workspaceId !== null && workflow.workspaceId !== workspaceId)
        )
          continue;

        workflows.set(workflow.id, { ...workflow, status: "archived" });
        archived += 1;
      }

      return archived;
    },
    materialize: async (plan) => {
      if (
        [...workflows.values()].some(
          (w) =>
            w.workspaceId === plan.workflow.workspaceId && w.presetKey === plan.workflow.presetKey,
        )
      )
        return false;

      workflows.set(plan.workflow.id, {
        ...plan.workflow,
        draftDefinition: definitionJson(plan.workflow.draftDefinition),
        consecutiveFailures: 0,
        suspendedReason: null,
      });
      versions.set(plan.version.id, {
        ...plan.version,
        definition: definitionJson(plan.version.definition),
      });

      for (const trigger of plan.triggers)
        triggers.set(trigger.id, { ...trigger, config: configJson(trigger.config) });

      return true;
    },
    outdatedPresetWorkflows: async (presetKey, version) =>
      [...workflows.values()].filter(
        (w) => w.presetKey === presetKey && (w.presetVersion ?? 0) < version,
      ),
    latestRevision: async (workflowId) =>
      Math.max(
        0,
        ...[...versions.values()].flatMap((v) => (v.workflowId === workflowId ? [v.revision] : [])),
      ),
    triggers: async (workflowId): Promise<StoredTrigger[]> =>
      [...triggers.values()].flatMap((trigger) =>
        trigger.workflowId === workflowId
          ? [
              {
                id: trigger.id,
                type: trigger.type,
                config: trigger.config,
                enabled: trigger.enabled,
              },
            ]
          : [],
      ),
    applyPresetUpdate: async (workflowId, fromVersion, plan, locked) => {
      const workflow = workflows.get(workflowId);

      if (
        !workflow ||
        workflow.status === "archived" ||
        (workflow.customizedAt !== null && !locked) ||
        workflow.presetVersion !== fromVersion
      )
        return false;

      const revision =
        Math.max(
          0,
          ...[...versions.values()].flatMap((v) =>
            v.workflowId === workflowId ? [v.revision] : [],
          ),
        ) + 1;

      const active = workflow.activeVersionId ? versions.get(workflow.activeVersionId) : undefined;

      // Unpublished edits stay: only a draft that is still the active version takes the preset's.
      const keepDraft =
        active !== undefined && !Bun.deepEquals(workflow.draftDefinition, active.definition);

      versions.set(plan.version.id, {
        ...plan.version,
        revision,
        definition: definitionJson(
          locked ? locked.merge(active?.definition ?? null) : plan.version.definition,
        ),
        publishedBy: locked ? (active?.publishedBy ?? null) : plan.version.publishedBy,
      });
      workflows.set(workflowId, {
        ...workflow,
        ...plan.workflowPatch,
        // A check's name and description follow the preset (nobody can rename one).
        name: locked ? locked.name : workflow.name,
        description: locked ? locked.description : workflow.description,
        draftDefinition: locked
          ? definitionJson(locked.merge(workflow.draftDefinition))
          : keepDraft
            ? workflow.draftDefinition
            : definitionJson(plan.workflowPatch.draftDefinition),
      });

      for (const entry of plan.triggers.enable) {
        const row = triggers.get(entry.id);

        if (row) triggers.set(entry.id, { ...row, enabled: true, nextRunAt: entry.nextRunAt });
      }

      for (const triggerId of plan.triggers.disable) {
        const row = triggers.get(triggerId);

        if (row) triggers.set(triggerId, { ...row, enabled: false, nextRunAt: null });
      }

      for (const trigger of plan.triggers.add)
        triggers.set(trigger.id, { ...trigger, config: configJson(trigger.config) });

      return true;
    },
    pendingRecords: async (limit, after) =>
      openRecords()
        .filter(
          (record) =>
            !after ||
            record.createdAt.getTime() > after.createdAt.getTime() ||
            (record.createdAt.getTime() === after.createdAt.getTime() && record.id > after.id),
        )
        .filter((record) => !liveResearch(record))
        .slice(0, limit),
    unresearchedRecords: async (workspaceId, kind, limit) =>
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
    staleRecords: async (before, limit) =>
      openRecords()
        .filter((record) => record.createdAt.getTime() < before.getTime() && !liveResearch(record))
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

      return clash ? null : created(insert(run));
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
