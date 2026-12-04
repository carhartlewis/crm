import type { WorkflowDefinition } from "@comp/workflows/definition";
import type { StepStatus } from "@comp/workflows/graph";
import type { JsonValue } from "@comp/workflows/json";
import type { MaterializePlan, StoredTrigger, UpdatePlan } from "@comp/workflows/presets";
import type {
  ItemStatusValue,
  RunStatusValue,
  RunTriggerType,
  SuspendedReason,
  WorkflowStatusValue,
} from "@comp/workflows/model";

/**
 * What the workflow engine reads and writes (spec 5, 7). Postgres in the API
 * (`workflow-store-pg.ts`); `createMemoryWorkflowStore` in tests. Every method that changes a row
 * says which statuses it changes it from, so two workers can never both move the same row.
 */

export interface WorkflowRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly ownerKind: "workspace" | "system";
  readonly presetKey: string | null;
  readonly presetVersion: number | null;
  readonly customizedAt: Date | null;
  readonly status: WorkflowStatusValue;
  readonly draftDefinition: JsonValue | null;
  readonly activeVersionId: string | null;
  readonly concurrency: number;
  readonly consecutiveFailures: number;
  readonly suspendedReason: SuspendedReason | null;
}

export interface VersionRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly workflowId: string;
  readonly revision: number;
  /** The frozen definition. The engine decodes it before it runs anything. */
  readonly definition: JsonValue;
  readonly source: string;
  readonly publishedBy: string | null;
}

export interface TriggerRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly workflowId: string;
  readonly type: "event" | "schedule";
  readonly config: JsonValue;
  readonly enabled: boolean;
  readonly nextRunAt: Date | null;
}

export interface EventRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly type: string;
  readonly subjectId: string | null;
  readonly actorUserId: string | null;
  readonly occurredAt: Date;
}

/**
 * Who moves a run (ADR 0057): the engine, the hub (a check's delivery until its built-in step
 * ends) or the scans (a vendor scan). The engine reads only `engine` runs.
 */
export type RunDriver = "engine" | "hub" | "scans";

export interface RunRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly workflowId: string;
  readonly versionId: string;
  readonly triggerType: RunTriggerType;
  readonly eventId: string | null;
  readonly triggerId: string | null;
  readonly scheduledSlot: Date | null;
  readonly requestKey: string | null;
  readonly dedupeKey: string | null;
  readonly input: JsonValue | null;
  readonly subjectKind: string | null;
  readonly subjectId: string | null;
  readonly status: RunStatusValue;
  readonly skippedReason: string | null;
  readonly error: string | null;
  readonly startedBy: string | null;
  readonly actsAs: string | null;
  readonly driver: RunDriver;
  readonly createdAt: Date;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
}

export interface StepRow {
  readonly id: string;
  readonly runId: string;
  readonly nodeKey: string;
  readonly nodeName: string;
  readonly status: StepStatus;
  readonly output: JsonValue | null;
  readonly error: string | null;
  readonly wouldDo: JsonValue | null;
  readonly log: string | null;
  readonly attempt: number;
  readonly resumeAt: Date | null;
  readonly resumeState: JsonValue | null;
  readonly eveSessionId: string | null;
  readonly leaseUntil: Date | null;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
}

export interface ItemRow {
  readonly id: string;
  readonly runId: string;
  readonly nodeKey: string;
  readonly index: number;
  readonly items: JsonValue;
  readonly status: ItemStatusValue;
  readonly output: JsonValue | null;
  readonly error: string | null;
  readonly attempt: number;
  readonly eveSessionId: string | null;
  readonly leaseUntil: Date | null;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
}

/** A run to insert, with one step row per node of its version. */
export interface NewRun {
  readonly id: string;
  readonly workspaceId: string;
  readonly workflowId: string;
  readonly versionId: string;
  readonly triggerType: RunTriggerType;
  readonly eventId: string | null;
  readonly triggerId: string | null;
  readonly scheduledSlot: Date | null;
  readonly requestKey: string | null;
  readonly dedupeKey: string | null;
  readonly input: JsonValue | null;
  readonly subjectKind: string | null;
  readonly subjectId: string | null;
  readonly startedBy: string | null;
  readonly actsAs: string | null;
  /** `engine` when left out. */
  readonly driver?: RunDriver;
  readonly steps: readonly {
    readonly id: string;
    readonly nodeKey: string;
    readonly nodeName: string;
  }[];
}

/** A run the store wrote (or found), for its `run` job and the status mirror. */
export interface CreatedRun {
  readonly id: string;
  readonly workspaceId: string;
  readonly workflowId: string;
  /** The event that started it, for an event run. */
  readonly eventId: string | null;
}

/** An event trigger that listens, with its workflow and the version it would run. */
export interface ListeningTrigger {
  readonly trigger: TriggerRow;
  readonly workflow: WorkflowRow;
  readonly version: VersionRow | null;
}

export type StepPatch = Partial<Omit<StepRow, "id" | "runId" | "nodeKey" | "nodeName">>;

export type ItemPatch = Partial<Omit<ItemRow, "id" | "runId" | "nodeKey" | "index" | "items">>;

export type RunPatch = Partial<
  Pick<RunRow, "status" | "skippedReason" | "error" | "actsAs" | "startedAt" | "finishedAt">
>;

/** An agent step or item whose session lease has passed (spec 5.3). */
export interface ExpiredLease {
  readonly runId: string;
  readonly workspaceId: string;
  readonly nodeKey: string;
  /** Null for a plain agent step. */
  readonly itemIndex: number | null;
  readonly sessionId: string;
}

/** A company or contact the cut-over gives a manual research run (spec 10, phase 2). */
export interface PendingRecord {
  readonly kind: "company" | "contact";
  readonly id: string;
  readonly workspaceId: string;
  /** With `id`, the cursor for the next page. */
  readonly createdAt: Date;
}

/**
 * A company or contact whose research status is still open (`pending` or `running`) with no live
 * run of its research workflow: a lost mirror, a lost job or a failed dispatch left it there.
 */
export interface StaleRecord extends PendingRecord {
  /** The newest run of its research workflow for it, when there is one. */
  readonly lastRun: Pick<RunRow, "id" | "status" | "skippedReason" | "error"> | null;
}

/** What one retention batch did (`pruneRuns`). */
export interface RunPruneBatch {
  readonly deleted: number;
  /** Rows the batch read, kept ones included. */
  readonly scanned: number;
  readonly cursor: string | null;
}

export type InsertRunResult =
  /** The run as the insert wrote it. */
  | { readonly kind: "created"; readonly run: RunRow }
  /** The same request key, or a live run with the same dedupe key. */
  | { readonly kind: "existing"; readonly run: CreatedRun };

export interface WorkflowStore {
  // Events and schedules (spec 4.5, 5). Dispatch is the hub's (ADR 0054, `hub/hub-store.ts`).

  /** Inserts a step's emits into the outbox, outside any record write. */
  recordEvents(
    events: readonly {
      readonly workspaceId: string;
      readonly type: string;
      readonly subjectId: string | null;
      readonly actorUserId: string | null;
    }[],
  ): Promise<void>;
  /**
   * In one transaction: locks schedule triggers due at `now`, asks `plan` for the run of each
   * (null for none) and its next due time, inserts the runs (unique on `(trigger_id,
   * scheduled_slot)`) and moves `next_run_at`.
   */
  claimSchedules(
    now: Date,
    limit: number,
    plan: (
      trigger: TriggerRow,
      workflow: WorkflowRow,
      version: VersionRow | null,
    ) => { readonly run: NewRun | null; readonly nextRunAt: Date | null },
  ): Promise<readonly CreatedRun[]>;
  /**
   * One retention batch: reads the next `window` finished runs (`succeeded`, `failed`,
   * `canceled`) in finish order after `after` that finished before `before`, and deletes up to
   * `limit` of them with their steps and items. A record's latest run of each workflow stays,
   * previews aside: its Runs tab and its research status read it. `cursor` is where the next
   * batch goes on (an opaque finish time), or null when this one reached `before` and the next
   * pass starts over.
   */
  pruneRuns(
    before: Date,
    after: string | null,
    limit: number,
    window: number,
  ): Promise<RunPruneBatch>;
  /**
   * Deletes up to `limit` preview versions made before `before` that no workflow has active and
   * no live run runs; their preview runs go with them. The number of versions deleted.
   */
  prunePreviewVersions(before: Date, limit: number): Promise<number>;

  // Runs.

  /** A manual or preview run; a known request key or a live dedupe key returns that run. */
  insertRun(run: NewRun): Promise<InsertRunResult>;
  run(runId: string): Promise<RunRow | null>;
  /**
   * The conditional claim (spec 5.1): `queued` or `waiting` becomes `running`. The run as it was
   * before, or null when another worker has it or it ended.
   */
  claimRun(runId: string): Promise<RunRow | null>;
  /** Changes the run only when its status is one of `from`. */
  updateRun(runId: string, patch: RunPatch, from: readonly RunStatusValue[]): Promise<boolean>;

  workflow(workflowId: string): Promise<WorkflowRow | null>;
  version(versionId: string): Promise<VersionRow | null>;
  /** Saves the draft as a `preview` version (never active): the next revision, previews count. */
  insertPreviewVersion(
    workflow: WorkflowRow,
    definition: WorkflowDefinition,
    startedBy: string,
    id: string,
  ): Promise<VersionRow>;

  steps(runId: string): Promise<readonly StepRow[]>;
  /** Changes the step only when its status is one of `from` (any status when omitted). */
  updateStep(
    runId: string,
    nodeKey: string,
    patch: StepPatch,
    from?: readonly StepStatus[],
  ): Promise<boolean>;

  items(runId: string, nodeKey: string): Promise<readonly ItemRow[]>;
  /** Inserts one row per batch; ON CONFLICT DO NOTHING on `(run_id, node_key, index)`. */
  insertItems(
    run: Pick<RunRow, "id" | "workspaceId">,
    nodeKey: string,
    batches: readonly { readonly id: string; readonly items: JsonValue }[],
  ): Promise<void>;
  updateItem(
    runId: string,
    nodeKey: string,
    index: number,
    patch: ItemPatch,
    from?: readonly ItemStatusValue[],
  ): Promise<boolean>;
  /** Cancel: every `pending` item of the run becomes `canceled`. */
  cancelPendingItems(runId: string): Promise<void>;
  /**
   * Cancels a live run in one transaction: the run becomes `canceled` and its `pending` items
   * too. The transaction's id, which the browser awaits on the run's shape, or null when the run
   * had already ended or the hub or the scans drive it (ADR 0057).
   */
  cancelRun(runId: string, finishedAt: Date): Promise<{ readonly txid: number } | null>;

  // Workflows.

  /** Counts a finished run: a failure adds one, a success resets to 0. The new count. */
  countRun(workflowId: string, failed: boolean): Promise<number>;
  suspendWorkflow(workflowId: string, reason: SuspendedReason): Promise<void>;
  /** The workspace's system workflow with this preset key, or null. */
  presetWorkflow(workspaceId: string, presetKey: string): Promise<WorkflowRow | null>;
  /** Whether the workflow has a live run about this record. */
  hasLiveRun(
    workspaceId: string,
    workflowId: string,
    subjectKind: string,
    subjectId: string,
  ): Promise<boolean>;

  // People.

  isMember(workspaceId: string, userId: string): Promise<boolean>;
  /** The workspace's first owner, else its first member. */
  workspaceOwner(workspaceId: string): Promise<string | null>;
  user(userId: string): Promise<{ readonly name: string; readonly email: string } | null>;

  // The research status mirror (spec 5.4).

  setEnrichment(
    kind: "company" | "contact",
    workspaceId: string,
    recordId: string,
    status: string,
    error: string | null,
  ): Promise<void>;

  // The reaper (spec 5.3).

  expiredLeases(now: Date): Promise<readonly ExpiredLease[]>;
  /** Live runs in `statuses` created before `before`, oldest first. */
  liveRuns(
    statuses: readonly RunStatusValue[],
    before: Date,
    limit: number,
  ): Promise<readonly RunRow[]>;
  /**
   * Code steps, and code items of `each` steps (`itemIndex` set), still `running` that started
   * before `before`: the worker or the sandbox died.
   */
  stalledSteps(
    before: Date,
  ): Promise<readonly { runId: string; nodeKey: string; itemIndex: number | null }[]>;
  /**
   * `waiting` runs created before `before` that nothing will wake: no `comp.wait` due after `now`
   * and no agent lease that ends after `now`. Their job was lost (a settle that came while a pass
   * still ran, a lost delayed job, or items that wait for a slot).
   */
  idleWaits(now: Date, before: Date): Promise<readonly string[]>;

  // Presets (spec 5.4).

  workspaces(): Promise<readonly string[]>;
  /** Workspaces with no workflow made from this preset key (in any status), oldest id first. */
  workspacesWithout(presetKey: string): Promise<readonly string[]>;
  /**
   * Archives the system workflows made from these preset keys, in one workspace or in every one
   * (null). Archived ones stay as they are. The number archived.
   */
  archivePresetWorkflows(
    presetKeys: readonly string[],
    workspaceId: string | null,
  ): Promise<number>;
  /** Writes the plan in one transaction; false when the workspace already has the preset key. */
  materialize(plan: MaterializePlan): Promise<boolean>;
  /** System workflows from this preset whose preset version is below `version`. */
  outdatedPresetWorkflows(presetKey: string, version: number): Promise<readonly WorkflowRow[]>;
  /** The newest revision; `applyPresetUpdate` takes the next one under its own lock. */
  latestRevision(workflowId: string): Promise<number>;
  triggers(workflowId: string): Promise<readonly StoredTrigger[]>;
  /**
   * Writes a preset update in one transaction, only while the workflow is still unchanged
   * (`customized_at` null and its preset version still `fromVersion`). The new version takes the
   * next revision under the workflow's row lock (a preview may have taken `plan.version.revision`
   * since), and a draft that differs from the active version (unpublished edits) is kept.
   */
  applyPresetUpdate(
    workflowId: string,
    fromVersion: number | null,
    plan: UpdatePlan,
    options?: LockedMerge,
  ): Promise<boolean>;

  /**
   * Companies and contacts whose research is still open and that no live research run is about,
   * in creation order after `after`: the cut-over runs them again, page by page.
   */
  pendingRecords(
    limit: number,
    after?: { readonly createdAt: Date; readonly id: string } | null,
  ): Promise<readonly PendingRecord[]>;
  /**
   * The workspace's records of this kind (not archived) still `pending` with no run of their
   * research workflow about them: they waited for the workflow to be made.
   */
  unresearchedRecords(
    workspaceId: string,
    kind: "company" | "contact",
    limit: number,
  ): Promise<readonly PendingRecord[]>;
  /** Open records created before `before` with no live research run (the reaper's reconcile). */
  staleRecords(before: Date, limit: number): Promise<readonly StaleRecord[]>;
}

/**
 * A check's update (ADR 0057): it moves a customized copy too. `merge` takes the preset's locked
 * parts into a stored definition and keeps its added steps; the new version is the active
 * version merged, published by the active version's publisher, and the draft is merged too.
 * `customized_at` stays. The name and description are the preset's: nobody can rename a check.
 */
export interface LockedMerge {
  readonly merge: (stored: JsonValue | null) => WorkflowDefinition;
  readonly name: string;
  readonly description: string;
}

/**
 * A definition as the JSON a `jsonb` column stores. A decoded definition is plain JSON already,
 * so the round trip only drops optional keys that are absent.
 */
export function definitionJson(definition: WorkflowDefinition): JsonValue {
  const json: JsonValue = JSON.parse(JSON.stringify(definition));

  return json;
}
