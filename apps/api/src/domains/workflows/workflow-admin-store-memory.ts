import { Clock, Effect } from "effect";
import type {
  AdminItem,
  AdminRun,
  AdminStep,
  AdminVersion,
  AdminWorkflow,
  WorkflowAdminStoreService,
} from "./workflow-admin-store.ts";
import type { Checkpoint, MemoryAdminSeed, MemoryTrigger } from "./admin-store/memory-rows.ts";

export type { MemoryTrigger } from "./admin-store/memory-rows.ts";

/**
 * The admin store in memory, for tests. It keeps the rules the Postgres store keeps: workspace
 * scoping, the next revision counting preview versions, the newest checkpoints only, and one chat
 * session per workflow and member. Tests provide `.store` with
 * `Layer.succeed(WorkflowAdminStore, memory.store)`.
 */
export function createMemoryWorkflowAdminStore(seed: MemoryAdminSeed = {}) {
  /** Each hold or release of a check's deliveries, in order (ADR 0057). */
  const holds: { workspaceId: string; listener: string; hold: boolean }[] = [];

  const roles = new Map((seed.members ?? []).map(([ws, user, role]) => [`${ws}:${user}`, role]));

  const people = new Map(
    (seed.users ?? []).map(([id, name, email]) => [id, { name, email }] as const),
  );

  const workflows = new Map<string, AdminWorkflow & { concurrency: number }>();
  const versions: AdminVersion[] = [];
  const triggers: MemoryTrigger[] = [];
  const checkpoints: Checkpoint[] = [];
  const runs: AdminRun[] = [];
  const steps = new Map<string, AdminStep[]>();
  const items = new Map<string, AdminItem[]>();
  const chats = new Map<string, string>();
  let txid = 100;
  let seq = 0;

  const scoped = (workspaceId: string, id: string) => {
    const workflow = workflows.get(id);

    return workflow?.workspaceId === workspaceId ? workflow : null;
  };

  const store: WorkflowAdminStoreService = {
    // Memory rows are written whole: nothing to derive.
    backfillDraftColumns: () => Effect.succeed(0),
    role: (workspaceId, userId) => Effect.sync(() => roles.get(`${workspaceId}:${userId}`) ?? null),
    connections: (workspaceId) =>
      Effect.sync(() =>
        (seed.connections ?? []).flatMap(({ workspaceId: owner, ...connection }) =>
          owner === workspaceId ? [connection] : [],
        ),
      ),
    users: (ids) =>
      Effect.sync(
        () =>
          new Map(
            ids.flatMap((id) => {
              const person = people.get(id);

              return person ? [[id, person] as const] : [];
            }),
          ),
      ),

    workflow: (workspaceId, id) => Effect.sync(() => scoped(workspaceId, id)),
    presetWorkflow: (workspaceId, presetKey) =>
      Effect.sync(
        () =>
          [...workflows.values()].find(
            (row) => row.workspaceId === workspaceId && row.presetKey === presetKey,
          ) ?? null,
      ),

    createWorkflow: (row) =>
      Effect.sync(() => {
        if (workflows.has(row.id)) return { created: false, txid: ++txid };

        workflows.set(row.id, {
          id: row.id,
          workspaceId: row.workspaceId,
          ownerKind: "workspace",
          presetKey: null,
          presetVersion: null,
          customizedAt: null,
          name: row.name,
          description: row.description,
          status: "draft",
          draftDefinition: row.draftDefinition,
          draftRevision: 1,
          activeVersionId: null,
          suspendedReason: null,
          createdBy: row.createdBy,
          concurrency: 5,
        });

        return { created: true, txid: ++txid };
      }),

    updateWorkflow: (workspaceId, id, patch, from) =>
      Effect.sync(() => {
        const workflow = scoped(workspaceId, id);

        if (!workflow || (from && !from.includes(workflow.status)))
          return { changed: false, txid: ++txid };

        workflows.set(id, {
          ...workflow,
          name: patch.name ?? workflow.name,
          description: patch.description ?? workflow.description,
          status: patch.status ?? workflow.status,
          suspendedReason: patch.clearSuspension ? null : workflow.suspendedReason,
        });

        if (patch.deliveries) holds.push({ workspaceId, ...patch.deliveries });

        return { changed: true, txid: ++txid };
      }),

    editDraft: (workspaceId, id, checkpoint, keep, decide) =>
      Effect.sync(() => {
        const workflow = scoped(workspaceId, id);

        if (!workflow) return null;

        const decision = decide(workflow);

        if (!decision.ok) return { ok: false, error: decision.error };

        checkpoints.push({
          id: checkpoint.id,
          workflowId: id,
          definition: workflow.draftDefinition,
          label: decision.label,
          seq: ++seq,
        });

        const mine = checkpoints
          .filter((entry) => entry.workflowId === id)
          .toSorted((a, b) => b.seq - a.seq);

        for (const old of mine.slice(keep)) checkpoints.splice(checkpoints.indexOf(old), 1);

        const rename = decision.rename ?? null;

        workflows.set(id, {
          ...workflow,
          draftDefinition: decision.draft,
          draftRevision: workflow.draftRevision + 1,
          name: rename?.name ?? workflow.name,
          description: rename?.description ?? workflow.description,
        });

        return { ok: true, value: null, txid: ++txid };
      }),

    undoDraft: (workspaceId, id) =>
      Effect.sync(() => {
        const workflow = scoped(workspaceId, id);

        if (!workflow) return null;

        const newest = checkpoints
          .filter((entry) => entry.workflowId === id)
          .toSorted((a, b) => b.seq - a.seq)[0];

        if (!newest) return null;

        checkpoints.splice(checkpoints.indexOf(newest), 1);
        workflows.set(id, {
          ...workflow,
          draftDefinition: newest.definition,
          draftRevision: workflow.draftRevision + 1,
        });

        return { txid: ++txid };
      }),

    publish: (workspaceId, id, plan) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        const workflow = scoped(workspaceId, id);

        if (!workflow) return null;

        const decision = plan(
          workflow,
          triggers.filter((row) => row.workflowId === id),
        );

        if (!decision.ok) return { ok: false, error: decision.error };

        const { version, patch, triggers: sync } = decision.plan;

        const revision =
          versions.reduce(
            (highest, row) => (row.workflowId === id ? Math.max(highest, row.revision) : highest),
            0,
          ) + 1;

        versions.push({
          id: version.id,
          workflowId: id,
          revision,
          definition: version.definition,
          source: version.source,
          publishedBy: version.publishedBy,
          note: version.note,
          createdAt: new Date(now),
        });

        workflows.set(id, {
          ...workflow,
          activeVersionId: version.id,
          status: patch.status,
          suspendedReason: null,
          customizedAt:
            patch.customizedAt === undefined ? workflow.customizedAt : patch.customizedAt,
          draftDefinition: patch.draftDefinition ?? workflow.draftDefinition,
          draftRevision:
            patch.draftDefinition === undefined
              ? workflow.draftRevision
              : workflow.draftRevision + 1,
          presetVersion: patch.presetVersion ?? workflow.presetVersion,
          concurrency: patch.concurrency ?? workflow.concurrency,
        });

        for (const entry of sync.enable) {
          const index = triggers.findIndex((row) => row.id === entry.id);
          const row = triggers[index];

          if (row) triggers[index] = { ...row, enabled: true, nextRunAt: entry.nextRunAt };
        }

        for (const [index, row] of triggers.entries())
          if (sync.disable.includes(row.id))
            triggers[index] = { ...row, enabled: false, nextRunAt: null };

        for (const row of sync.add)
          triggers.push({
            id: row.id,
            workflowId: row.workflowId,
            type: row.type,
            config: JSON.parse(JSON.stringify(row.config)),
            enabled: row.enabled,
            nextRunAt: row.nextRunAt,
          });

        return { ok: true, value: { revision }, txid: ++txid };
      }),

    version: (workflowId, versionId) =>
      Effect.sync(
        () => versions.find((row) => row.id === versionId && row.workflowId === workflowId) ?? null,
      ),
    versions: (workflowId) =>
      Effect.sync(() =>
        versions
          .filter((row) => row.workflowId === workflowId && row.source !== "preview")
          .toSorted((a, b) => b.revision - a.revision),
      ),

    run: (workspaceId, runId) =>
      Effect.sync(
        () => runs.find((row) => row.id === runId && row.workspaceId === workspaceId) ?? null,
      ),
    latestRun: (workflowId, preview) =>
      Effect.sync(
        () =>
          runs.findLast(
            (row) => row.workflowId === workflowId && (row.triggerType === "preview") === preview,
          ) ?? null,
      ),
    steps: (runId) => Effect.sync(() => steps.get(runId) ?? []),
    items: (runId) => Effect.sync(() => items.get(runId) ?? []),
    subjectRuns: (workspaceId, kind, subjectId, limit) =>
      Effect.sync(() =>
        runs
          .filter(
            (row) =>
              row.workspaceId === workspaceId &&
              row.subjectKind === kind &&
              row.subjectId === subjectId &&
              row.triggerType !== "preview",
          )
          .toReversed()
          .slice(0, limit)
          .map((row) =>
            Object.assign({}, row, { workflowName: workflows.get(row.workflowId)?.name ?? "" }),
          ),
      ),

    chatSession: (workflowId, userId) =>
      Effect.sync(() => chats.get(`${workflowId}:${userId}`) ?? null),
    saveChatSession: (row) =>
      Effect.sync(() => {
        const key = `${row.workflowId}:${row.userId}`;
        const found = chats.get(key);

        if (found) return found;

        chats.set(key, row.sessionId);

        return row.sessionId;
      }),
    replaceChatSession: (workflowId, userId, from, to) =>
      Effect.sync(() => {
        const key = `${workflowId}:${userId}`;

        if (chats.get(key) === from) chats.set(key, to);

        return chats.get(key) ?? to;
      }),
  };

  return {
    store,
    holds,
    workflows,
    versions,
    triggers,
    checkpoints,
    /** Seeds a workflow as the engine or provisioning would have written it. */
    putWorkflow: (row: AdminWorkflow) => workflows.set(row.id, { ...row, concurrency: 5 }),
    putVersion: (row: AdminVersion) => versions.push(row),
    putRun: (
      run: AdminRun,
      runSteps: readonly AdminStep[] = [],
      runItems: readonly AdminItem[] = [],
    ) => {
      runs.push(run);
      steps.set(run.id, [...runSteps]);
      items.set(run.id, [...runItems]);
    },
    setRun: (runId: string, patch: Partial<AdminRun>) => {
      const index = runs.findIndex((row) => row.id === runId);
      const run = runs[index];

      if (run) runs[index] = { ...run, ...patch };
    },
  };
}
