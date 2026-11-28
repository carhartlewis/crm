import {
  WORKFLOW_RUN_ITEMS_SYNC_PATH,
  WORKFLOW_RUN_STEPS_SYNC_PATH,
  WORKFLOW_RUNS_SYNC_PATH,
  WORKFLOW_STEP_ITEMS_SYNC_PATH,
  WORKFLOW_STEP_RUNS_SYNC_PATH,
  WORKFLOW_TRIGGERS_SYNC_PATH,
  WORKFLOW_VERSIONS_SYNC_PATH,
  WORKFLOWS_SYNC_PATH,
  type WorkflowGraph,
} from "@crm/core/api";
import { createId, ID_PREFIXES } from "@crm/core/ids";
import type { JsonValue } from "@crm/workflows/json";
import { electricCollectionOptions } from "@tanstack/electric-db-collection";
import { createCollection } from "@tanstack/react-db";
import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { request } from "./api-fetch.ts";
import { checkedTxid, isoTimestamp, perRecord, perWorkspace } from "./sync-collections.ts";
import { workflowKeys } from "./workflows.ts";

/**
 * Workflows, their drafts without code, versions, triggers, runs, step runs and `each` batches,
 * synced through Electric (spec 8.9, ADR 0012, ADR 0038, ADR 0042). Read only on the client: every
 * write goes through the Workflows API, which returns the Postgres txid that the mutation awaits
 * in the collections that show it before it resolves. Load this module with a dynamic import from
 * route loaders, so TanStack DB stays out of cold entry. The workspace-wide shapes leave out what
 * holds code or can be large: step code, a run's input, a step's output, log and wait state, and a
 * batch's records and answers. The run on screen syncs those through its own shapes
 * (`workflowRunStepsCollection`, `workflowRunItemsCollection`); step code and run input never sync.
 *
 * Rows are type aliases, not interfaces: TanStack DB rows need an implicit index signature.
 */

/** One thing that must be fixed before the draft can publish. */
export type WorkflowProblemRow = { readonly path: string; readonly message: string };

/** A workflow as Electric syncs it, without `draft_definition` (the draft with code). */
export type WorkflowRow = {
  readonly id: string;
  readonly workspace_id: string;
  /** `workspace` or `system`. */
  readonly owner_kind: string;
  readonly preset_key: string | null;
  readonly preset_version: number | null;
  readonly customized_at: string | null;
  readonly name: string;
  readonly description: string;
  /** `draft`, `active`, `paused` or `archived`. */
  readonly status: string;
  /** The draft without code: every step has `hasCode` instead (ADR 0042). */
  readonly draft_graph: WorkflowGraph;
  /** What must be fixed before the draft can publish. */
  readonly draft_problems: readonly WorkflowProblemRow[];
  /** The draft is not the active version: "Publish changes". */
  readonly draft_differs: boolean;
  /** Bumped by every draft write. 0 is a row the API has not derived the draft columns for yet. */
  readonly draft_revision: number;
  readonly active_version_id: string | null;
  readonly concurrency: number;
  readonly consecutive_failures: number;
  /** `repeated_failures` or `publisher_left` while suspended. */
  readonly suspended_reason: string | null;
  readonly created_by: string | null;
  readonly created_at: string;
  readonly updated_at: string;
};

/** A version of a workflow, without its `definition`. */
export type WorkflowVersionRow = {
  readonly id: string;
  readonly workspace_id: string;
  readonly workflow_id: string;
  readonly revision: number;
  /** `member`, `preset`, `preset_reset`, or `preview` (a preview run's frozen draft). */
  readonly source: string;
  readonly published_by: string | null;
  readonly note: string | null;
  readonly created_at: string;
};

/** A published trigger row. A manual run has no row. */
export type WorkflowTriggerRow = {
  readonly id: string;
  readonly workspace_id: string;
  readonly workflow_id: string;
  /** `event` or `schedule`. */
  readonly type: string;
  /** `{ event }`, or the schedule: `{ cron, timezone }` or `{ every, timezone }`. */
  readonly config: JsonValue;
  readonly enabled: boolean;
  readonly next_run_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
};

/** A run, without `input`. */
export type WorkflowRunRow = {
  readonly id: string;
  readonly workspace_id: string;
  readonly workflow_id: string;
  readonly version_id: string;
  /** `event`, `schedule`, `manual` or `preview`. */
  readonly trigger_type: string;
  readonly event_id: string | null;
  readonly trigger_id: string | null;
  readonly scheduled_slot: string | null;
  readonly request_key: string | null;
  readonly dedupe_key: string | null;
  readonly subject_kind: string | null;
  readonly subject_id: string | null;
  /** `queued`, `running`, `waiting`, `succeeded`, `failed` or `canceled`. */
  readonly status: string;
  readonly skipped_reason: string | null;
  readonly error: string | null;
  readonly started_by: string | null;
  readonly acts_as: string | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly finished_at: string | null;
};

/** One step of one run, without `output`, `resume_state` and `log`. */
export type WorkflowStepRunRow = {
  readonly id: string;
  readonly workspace_id: string;
  readonly run_id: string;
  readonly node_key: string;
  readonly node_name: string;
  /** `pending`, `running`, `waiting`, `succeeded`, `failed` or `skipped`. */
  readonly status: string;
  readonly error: string | null;
  /** A preview's writes: `[{ tool, connectionId?, input, summary? }]`. */
  readonly would_do: JsonValue;
  readonly attempt: number;
  readonly resume_at: string | null;
  readonly eve_session_id: string | null;
  readonly lease_until: string | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly finished_at: string | null;
};

/** One batch of an `each` step, without `items` and `output`. */
export type WorkflowStepItemRow = {
  readonly id: string;
  readonly workspace_id: string;
  readonly run_id: string;
  readonly node_key: string;
  readonly index: number;
  /** `pending`, `running`, `waiting`, `succeeded`, `failed` or `canceled`. */
  readonly status: string;
  readonly error: string | null;
  readonly attempt: number;
  readonly eve_session_id: string | null;
  readonly lease_until: string | null;
  readonly created_at: string;
  readonly started_at: string | null;
  readonly finished_at: string | null;
};

/** One step of the run on screen, with what the workspace-wide shape leaves out. */
export type WorkflowRunStepRow = WorkflowStepRunRow & {
  readonly output: JsonValue | null;
  /** The first 8 KB of what the step printed. */
  readonly log: string | null;
  /** `crm.wait`: the state the step resumes with. */
  readonly resume_state: JsonValue | null;
};

/** One batch of the run on screen, with its records and the answer. */
export type WorkflowRunItemRow = WorkflowStepItemRow & {
  /** The batch: record ids, as the plan step listed them. */
  readonly items: JsonValue;
  readonly output: JsonValue | null;
};

/** How long a run's details keep syncing after nothing shows them. */
const RUN_DETAIL_GC_MS = 15_000;

/** A read-only synced collection per workspace, with the workspace in the shape URL. */
function readOnly<R extends { readonly id: string }>(name: string, path: string) {
  return perWorkspace((workspaceId: string) =>
    createCollection(
      electricCollectionOptions<R>({
        id: `${name}:${workspaceId}`,
        getKey: (row) => row.id,
        // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- TanStack DB's option name (an Electric "shape").
        shapeOptions: {
          url: new URL(path, window.location.origin).href,
          params: { workspace: workspaceId },
          parser: { timestamptz: isoTimestamp },
        },
      }),
    ),
  );
}

export const workflowsCollection = readOnly<WorkflowRow>("workflows", WORKFLOWS_SYNC_PATH);

export const workflowTriggersCollection = readOnly<WorkflowTriggerRow>(
  "workflow-triggers",
  WORKFLOW_TRIGGERS_SYNC_PATH,
);

export const workflowRunsCollection = readOnly<WorkflowRunRow>(
  "workflow-runs",
  WORKFLOW_RUNS_SYNC_PATH,
);

export const workflowStepRunsCollection = readOnly<WorkflowStepRunRow>(
  "workflow-step-runs",
  WORKFLOW_STEP_RUNS_SYNC_PATH,
);

export const workflowStepItemsCollection = readOnly<WorkflowStepItemRow>(
  "workflow-step-items",
  WORKFLOW_STEP_ITEMS_SYNC_PATH,
);

export const workflowVersionsCollection = readOnly<WorkflowVersionRow>(
  "workflow-versions",
  WORKFLOW_VERSIONS_SYNC_PATH,
);

/** A read-only synced collection of one run's rows, created when the run shows. */
function perRun<R extends { readonly id: string }>(name: string, path: string) {
  return perRecord((workspaceId: string, runId: string) =>
    createCollection(
      electricCollectionOptions<R>({
        id: `${name}:${workspaceId}:${runId}`,
        getKey: (row) => row.id,
        gcTime: RUN_DETAIL_GC_MS,
        // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- TanStack DB's option name (an Electric "shape").
        shapeOptions: {
          url: new URL(path, window.location.origin).href,
          params: { workspace: workspaceId, run: runId },
          parser: { timestamptz: isoTimestamp },
        },
      }),
    ),
  );
}

/**
 * Every step of one run with its output, log and wait state, live while the run shows (the
 * editor's canvas, logs and detail panel). Stops syncing shortly after nothing reads it.
 */
export const workflowRunStepsCollection = perRun<WorkflowRunStepRow>(
  "workflow-run-steps",
  WORKFLOW_RUN_STEPS_SYNC_PATH,
);

/** Every batch of one run's `each` steps with its records and answer, as above. */
export const workflowRunItemsCollection = perRun<WorkflowRunItemRow>(
  "workflow-run-items",
  WORKFLOW_RUN_ITEMS_SYNC_PATH,
);

export type WorkflowsCollection = ReturnType<typeof workflowsCollection>;

export type WorkflowVersionsCollection = ReturnType<typeof workflowVersionsCollection>;

export type WorkflowTriggersCollection = ReturnType<typeof workflowTriggersCollection>;

export type WorkflowRunsCollection = ReturnType<typeof workflowRunsCollection>;

export type WorkflowStepRunsCollection = ReturnType<typeof workflowStepRunsCollection>;

export type WorkflowStepItemsCollection = ReturnType<typeof workflowStepItemsCollection>;

/**
 * The list needs workflows, triggers and runs; the editor and fill progress also steps, batches
 * and (the editor) versions.
 */
export type WorkflowSyncSet = "list" | "all";

/** Starts the workspace's workflow syncs and resolves when their first snapshots are in. */
export async function preloadWorkflows(workspaceId: string, which: WorkflowSyncSet = "all") {
  const list = [
    workflowsCollection(workspaceId).preload(),
    workflowTriggersCollection(workspaceId).preload(),
    workflowRunsCollection(workspaceId).preload(),
  ];

  const editor =
    which === "all"
      ? [
          workflowStepRunsCollection(workspaceId).preload(),
          workflowStepItemsCollection(workspaceId).preload(),
          workflowVersionsCollection(workspaceId).preload(),
        ]
      : [];

  await Promise.all([...list, ...editor]);
}

// ---------------------------------------------------------------------------------------------
// Waiting for a write to sync back. Pure enough to test with fake collections.

/** The part of an Electric collection a write waits on. */
export interface TxidWaiter {
  preload(): Promise<void>;
  readonly utils: { awaitTxId(txid: number, timeout?: number): Promise<boolean> };
}

/** Settles once the write's transaction has arrived in the collection's stream. */
export async function awaitTxid(collection: TxidWaiter, txid: number) {
  await collection.preload();
  await collection.utils.awaitTxId(checkedTxid(txid));
}

/** An Electric change message, as `awaitMatch` passes it (only the parts read here). */
type ChangeMessage = { readonly headers: object; readonly value?: unknown };

/** The part of the runs collection a started run waits on. */
export interface RunWaiter {
  preload(): Promise<void>;
  get(id: string): { readonly status: string } | undefined;
  readonly utils: {
    awaitMatch(match: (message: ChangeMessage) => boolean, timeout?: number): Promise<boolean>;
  };
}

function rowOf(message: ChangeMessage): { id?: unknown; status?: unknown } | null {
  const value = message.value;

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Electric's message value is untyped here.
  return typeof value === "object" && value !== null ? value : null;
}

/**
 * Settles once the run's row is in the runs collection (start and preview answer a run id, not a
 * txid), or once it shows `status` when one is given (cancel). A run that is slow to sync never
 * fails the action: the server has already started or stopped it.
 */
export async function awaitRunRow(
  collection: RunWaiter,
  runId: string,
  status?: (status: string) => boolean,
  timeout = 15_000,
) {
  await collection.preload();

  const shows = (row: { readonly status: string } | undefined) =>
    row !== undefined && (status === undefined || status(row.status));

  if (shows(collection.get(runId))) return;

  await collection.utils
    .awaitMatch((message) => {
      const row = rowOf(message);

      return (
        row?.id === runId &&
        (status === undefined || (String(row.status) === row.status && status(row.status)))
      );
    }, timeout)
    .catch(() => false);
}

// ---------------------------------------------------------------------------------------------
// Writes. Each settles after its change has synced back, so the page that reads the synced rows
// shows it at once; a refusal throws the API's message.

const workflowPath = (id: string) => `/api/workflows/${encodeURIComponent(id)}`;

/** A JSON request body. */
type Body = Readonly<Record<string, JsonValue | undefined>>;

const post = <T>(path: string, body?: Body) =>
  request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

/** What the workflow writes need to find the collection and the cached reads. */
export interface WorkflowTarget {
  readonly userId: string;
  readonly workspaceId: string;
  readonly id: string;
}

/**
 * The detail read holds what never syncs (`canEdit`, `presetUpdate`). A reset can change the
 * preset update, so it refreshes the read; every other write shows through the shapes alone.
 */
const refreshDetail = (client: QueryClient, target: WorkflowTarget) =>
  client.invalidateQueries({
    queryKey: workflowKeys.detail(target.userId, target.workspaceId, target.id),
    exact: true,
  });

/** A per-press key: a retry of one press starts one run. Not a record id. */
export const newRequestKey = () => crypto.randomUUID();

/** The id of a workflow New workflow is about to make: one per page visit, kept across retries. */
export const newWorkflowId = () => createId(ID_PREFIXES.workflow);

/**
 * New workflow (spec 8.2): makes the draft with a browser id, starts its chat with the member's
 * request as the first message, and settles once the row has synced. Returns the id, for the
 * editor route. Pass the same `id` (`newWorkflowId`) on every try: when the agent is down the draft
 * stays, and a retry with its id finishes it instead of making another "Untitled workflow".
 */
export const createWorkflowMutation = mutationOptions({
  mutationKey: [...workflowKeys.all, "create"],
  mutationFn: async ({
    workspaceId,
    id,
    message,
    name,
  }: {
    workspaceId: string;
    id: string;
    message: string;
    name?: string;
  }) => {
    const { txid } = await post<{ txid: number }>("/api/workflows", { id, message, name });

    await awaitTxid(workflowsCollection(workspaceId), txid);

    return id;
  },
});

/**
 * Publish: the draft becomes the active version. Returns the new revision. `draftRevision` is the
 * synced draft the member reviewed: the API refuses the publish when the draft changed since (the
 * agent or another member edited it). Settles once the workflow and its new version have synced.
 */
export const publishWorkflowMutation = mutationOptions({
  mutationKey: [...workflowKeys.all, "publish"],
  mutationFn: async (target: WorkflowTarget & { note: string; draftRevision?: number }) => {
    const { txid, revision } = await post<{ txid: number; revision: number }>(
      `${workflowPath(target.id)}/publish`,
      { note: target.note, draftRevision: target.draftRevision },
    );

    await Promise.all([
      awaitTxid(workflowsCollection(target.workspaceId), txid),
      awaitTxid(workflowVersionsCollection(target.workspaceId), txid),
    ]);

    return revision;
  },
});

/** Renames the workflow, or changes its description. */
export const renameWorkflowMutation = mutationOptions({
  mutationKey: [...workflowKeys.all, "rename"],
  mutationFn: async (target: WorkflowTarget & { name?: string; description?: string }) => {
    const { txid } = await request<{ txid: number }>(workflowPath(target.id), {
      method: "PATCH",
      body: JSON.stringify({ name: target.name, description: target.description }),
    });

    await awaitTxid(workflowsCollection(target.workspaceId), txid);
  },
});

/**
 * Restore to draft: a version becomes the draft again. Publish makes it active. Settles once the
 * restored draft has synced (no version is written).
 */
export const restoreVersionMutation = mutationOptions({
  mutationKey: [...workflowKeys.all, "restore"],
  mutationFn: async (target: WorkflowTarget & { versionId: string }) => {
    const { txid } = await post<{ txid: number }>(
      `${workflowPath(target.id)}/versions/${encodeURIComponent(target.versionId)}/restore`,
    );

    await awaitTxid(workflowsCollection(target.workspaceId), txid);
  },
});

/**
 * Reset to default: the preset becomes the active version and the draft (owners and admins).
 * Settles once the workflow and the preset's new version have synced.
 */
export const resetWorkflowMutation = mutationOptions({
  mutationKey: [...workflowKeys.all, "reset"],
  mutationFn: async (target: WorkflowTarget, { client }) => {
    const { txid } = await post<{ txid: number }>(`${workflowPath(target.id)}/reset`);

    await Promise.all([
      awaitTxid(workflowsCollection(target.workspaceId), txid),
      awaitTxid(workflowVersionsCollection(target.workspaceId), txid),
    ]);
    await refreshDetail(client, target);
  },
});

export type WorkflowStatusAction = "pause" | "resume" | "archive";

/** Pause, Resume (also ends a suspension) or Archive one workflow. */
export const setWorkflowStatusMutation = mutationOptions({
  mutationKey: [...workflowKeys.all, "status"],
  mutationFn: async (target: WorkflowTarget & { action: WorkflowStatusAction }) => {
    const { txid } = await post<{ txid: number }>(`${workflowPath(target.id)}/${target.action}`);

    await awaitTxid(workflowsCollection(target.workspaceId), txid);
  },
});

/** What a bulk action did: the ones that changed, and the ones left as they were, with why. */
export interface BulkWorkflowResult {
  readonly done: readonly string[];
  readonly skipped: readonly { readonly id: string; readonly message: string }[];
}

/** The list's bulk Pause, Resume and Archive (at most 200 at once). */
export const bulkWorkflowsMutation = mutationOptions({
  mutationKey: [...workflowKeys.all, "bulk"],
  mutationFn: async ({
    workspaceId,
    action,
    ids,
  }: {
    workspaceId: string;
    action: WorkflowStatusAction;
    ids: readonly string[];
  }): Promise<BulkWorkflowResult> => {
    const result = await post<BulkWorkflowResult & { txid: number }>("/api/workflows/bulk", {
      action,
      ids,
    });

    // Nothing changed: the transaction wrote no row, so its txid never arrives.
    if (result.done.length > 0) await awaitTxid(workflowsCollection(workspaceId), result.txid);

    return { done: result.done, skipped: result.skipped };
  },
});

/** A run that started, or the one that was already going (`existing`). */
export interface StartedRun {
  readonly runId: string;
  readonly existing: boolean;
}

/**
 * Run now: a manual run of the active version. `requestKey` defaults to a new key per call; pass
 * the same key to retry one press. Settles once the run's row has synced, so the canvas and logs
 * can pick it at once.
 */
export const runWorkflowMutation = mutationOptions({
  mutationKey: [...workflowKeys.all, "run"],
  mutationFn: async (
    target: Omit<WorkflowTarget, "userId"> & {
      requestKey?: string;
      input?: Readonly<Record<string, JsonValue>>;
    },
  ) => {
    const started = await post<StartedRun>(`${workflowPath(target.id)}/runs`, {
      requestKey: target.requestKey ?? newRequestKey(),
      input: target.input,
    });

    await awaitRunRow(workflowRunsCollection(target.workspaceId), started.runId);

    return started;
  },
});

/** A preview of the draft: reads are real, writes are recorded as "would do". */
export const previewWorkflowMutation = mutationOptions({
  mutationKey: [...workflowKeys.all, "preview"],
  mutationFn: async (
    target: Omit<WorkflowTarget, "userId"> & { input?: Readonly<Record<string, JsonValue>> },
  ) => {
    const started = await post<StartedRun>(`${workflowPath(target.id)}/preview`, {
      input: target.input,
    });

    await awaitRunRow(workflowRunsCollection(target.workspaceId), started.runId);

    return started;
  },
});

const ENDED = new Set(["succeeded", "failed", "canceled"]);

/**
 * Stops a run: no new steps or batches start; running ones finish. Settles once the run shows as
 * ended. Returns false when the run had already ended.
 */
export const cancelRunMutation = mutationOptions({
  mutationKey: [...workflowKeys.all, "cancel"],
  mutationFn: async (target: Omit<WorkflowTarget, "userId"> & { runId: string }) => {
    const result = await post<{ canceled: boolean; txid: number | null }>(
      `${workflowPath(target.id)}/runs/${encodeURIComponent(target.runId)}/cancel`,
    );

    if (!result.canceled) return false;

    const runs = workflowRunsCollection(target.workspaceId);

    // The answer carries the txid of the cancel. Without one, wait until the run shows as ended.
    if (Number.isSafeInteger(result.txid)) await awaitTxid(runs, Number(result.txid));
    else await awaitRunRow(runs, target.runId, (status) => ENDED.has(status));

    return true;
  },
});

/**
 * "Fill the rest" (spec 9.1): a manual run of the workspace's `fill-field` system workflow. Read
 * `fillEstimateQuery` first and confirm above 50 records. `pressId` defaults to a new key per
 * call; `existing` is true when a fill of this field was already going (one per field).
 */
export const startFillMutation = mutationOptions({
  mutationKey: [...workflowKeys.all, "fill"],
  mutationFn: async ({
    workspaceId,
    fieldId,
    refill,
    pressId,
  }: {
    workspaceId: string;
    fieldId: string;
    refill?: boolean;
    pressId?: string;
  }) => {
    const started = await post<StartedRun>(`/api/fields/${encodeURIComponent(fieldId)}/fill`, {
      pressId: pressId ?? newRequestKey(),
      refill,
    });

    await awaitRunRow(workflowRunsCollection(workspaceId), started.runId);

    return started;
  },
});
