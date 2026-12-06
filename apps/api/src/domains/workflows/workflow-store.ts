import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { WorkflowDefinition } from "@comp/workflows/definition";
import type { StepStatus } from "@comp/workflows/graph";
import type { JsonValue } from "@comp/workflows/json";
import type { MaterializePlan, StoredTrigger, UpdatePlan } from "@comp/workflows/presets";
import type { ItemStatusValue, RunStatusValue, SuspendedReason } from "@comp/workflows/model";
import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { Kv } from "../../platform/kv.ts";
import { Postgres } from "../../platform/postgres.ts";
import type {
  CreatedRun,
  ExpiredLease,
  InsertRunResult,
  ItemPatch,
  ItemRow,
  NewRun,
  PendingRecord,
  RunPatch,
  RunPruneBatch,
  RunRow,
  StaleRecord,
  StepPatch,
  StepRow,
  TriggerRow,
  VersionRow,
  WorkflowRow,
} from "./store/rows.ts";
import { pgWorkflowStore } from "./workflow-store-pg.ts";

export type * from "./store/rows.ts";

export { definitionJson } from "./store/definition-json.ts";

/**
 * What the workflow engine reads and writes (spec 5, 7). Postgres in the API
 * (`workflow-store-pg.ts`); `createMemoryWorkflowStore` in tests. Every method that changes a row
 * says which statuses it changes it from, so two workers can never both move the same row. Every
 * call fails with a `StoreError` (ADR 0062).
 */

type Call<A> = Effect.Effect<A, StoreError>;

/** The planned run of one due schedule trigger, and when it is due next. */
export type SchedulePlan = (
  trigger: TriggerRow,
  workflow: WorkflowRow,
  version: VersionRow | null,
) => { readonly run: NewRun | null; readonly nextRunAt: Date | null };

export interface WorkflowStoreService {
  // Events and schedules (spec 4.5, 5). Dispatch is the hub's (ADR 0054, `hub/hub-store.ts`).

  /** Inserts a step's emits into the outbox, outside any record write. */
  readonly recordEvents: (
    events: readonly {
      readonly workspaceId: string;
      readonly type: string;
      readonly subjectId: string | null;
      readonly actorUserId: string | null;
    }[],
  ) => Call<void>;
  /**
   * In one transaction: locks schedule triggers due at `now`, asks `plan` for the run of each
   * (null for none) and its next due time, inserts the runs (unique on `(trigger_id,
   * scheduled_slot)`) and moves `next_run_at`.
   */
  readonly claimSchedules: (
    now: Date,
    limit: number,
    plan: SchedulePlan,
  ) => Call<readonly CreatedRun[]>;
  /**
   * One retention batch: reads the next `window` finished runs (`succeeded`, `failed`,
   * `canceled`) in finish order after `after` that finished before `before`, and deletes up to
   * `limit` of them with their steps and items. A record's latest run of each workflow stays,
   * previews aside: its Runs tab and its research status read it. `cursor` is where the next
   * batch goes on (an opaque finish time), or null when this one reached `before` and the next
   * pass starts over.
   */
  readonly pruneRuns: (
    before: Date,
    after: string | null,
    limit: number,
    window: number,
  ) => Call<RunPruneBatch>;
  /**
   * Deletes up to `limit` preview versions made before `before` that no workflow has active and
   * no live run runs; their preview runs go with them. The number of versions deleted.
   */
  readonly prunePreviewVersions: (before: Date, limit: number) => Call<number>;

  // Runs.

  /** A manual or preview run; a known request key or a live dedupe key returns that run. */
  readonly insertRun: (run: NewRun) => Call<InsertRunResult>;
  readonly run: (runId: string) => Call<RunRow | null>;
  /**
   * The conditional claim (spec 5.1): `queued` or `waiting` becomes `running`. The run as it was
   * before, or null when another worker has it or it ended.
   */
  readonly claimRun: (runId: string) => Call<RunRow | null>;
  /** Changes the run only when its status is one of `from`. */
  readonly updateRun: (
    runId: string,
    patch: RunPatch,
    from: readonly RunStatusValue[],
  ) => Call<boolean>;

  readonly workflow: (workflowId: string) => Call<WorkflowRow | null>;
  readonly version: (versionId: string) => Call<VersionRow | null>;
  /** Saves the draft as a `preview` version (never active): the next revision, previews count. */
  readonly insertPreviewVersion: (
    workflow: WorkflowRow,
    definition: WorkflowDefinition,
    startedBy: string,
    id: string,
  ) => Call<VersionRow>;

  readonly steps: (runId: string) => Call<readonly StepRow[]>;
  /** Changes the step only when its status is one of `from` (any status when omitted). */
  readonly updateStep: (
    runId: string,
    nodeKey: string,
    patch: StepPatch,
    from?: readonly StepStatus[],
  ) => Call<boolean>;

  readonly items: (runId: string, nodeKey: string) => Call<readonly ItemRow[]>;
  /** Inserts one row per batch; ON CONFLICT DO NOTHING on `(run_id, node_key, index)`. */
  readonly insertItems: (
    run: Pick<RunRow, "id" | "workspaceId">,
    nodeKey: string,
    batches: readonly { readonly id: string; readonly items: JsonValue }[],
  ) => Call<void>;
  readonly updateItem: (
    runId: string,
    nodeKey: string,
    index: number,
    patch: ItemPatch,
    from?: readonly ItemStatusValue[],
  ) => Call<boolean>;
  /** Cancel: every `pending` item of the run becomes `canceled`. */
  readonly cancelPendingItems: (runId: string) => Call<void>;
  /**
   * Cancels a live run in one transaction: the run becomes `canceled` and its `pending` items
   * too. The transaction's id, which the browser awaits on the run's shape, or null when the run
   * had already ended or the hub or the scans drive it (ADR 0057).
   */
  readonly cancelRun: (runId: string, finishedAt: Date) => Call<{ readonly txid: number } | null>;

  // Workflows.

  /** Counts a finished run: a failure adds one, a success resets to 0. The new count. */
  readonly countRun: (workflowId: string, failed: boolean) => Call<number>;
  readonly suspendWorkflow: (workflowId: string, reason: SuspendedReason) => Call<void>;
  /** The workspace's system workflow with this preset key, or null. */
  readonly presetWorkflow: (workspaceId: string, presetKey: string) => Call<WorkflowRow | null>;
  /** Whether the workflow has a live run about this record. */
  readonly hasLiveRun: (
    workspaceId: string,
    workflowId: string,
    subjectKind: string,
    subjectId: string,
  ) => Call<boolean>;

  // People.

  readonly isMember: (workspaceId: string, userId: string) => Call<boolean>;
  /** The workspace's first owner, else its first member. */
  readonly workspaceOwner: (workspaceId: string) => Call<string | null>;
  readonly user: (userId: string) => Call<{ readonly name: string; readonly email: string } | null>;

  // The research status mirror (spec 5.4).

  readonly setEnrichment: (
    kind: "company" | "contact",
    workspaceId: string,
    recordId: string,
    status: string,
    error: string | null,
  ) => Call<void>;

  // The reaper (spec 5.3).

  readonly expiredLeases: (now: Date) => Call<readonly ExpiredLease[]>;
  /** Live runs in `statuses` created before `before`, oldest first. */
  readonly liveRuns: (
    statuses: readonly RunStatusValue[],
    before: Date,
    limit: number,
  ) => Call<readonly RunRow[]>;
  /**
   * Code steps, and code items of `each` steps (`itemIndex` set), still `running` that started
   * before `before`: the worker or the sandbox died.
   */
  readonly stalledSteps: (
    before: Date,
  ) => Call<readonly { runId: string; nodeKey: string; itemIndex: number | null }[]>;
  /**
   * `waiting` runs created before `before` that nothing will wake: no `comp.wait` due after `now`
   * and no agent lease that ends after `now`. Their job was lost (a settle that came while a pass
   * still ran, a lost delayed job, or items that wait for a slot).
   */
  readonly idleWaits: (now: Date, before: Date) => Call<readonly string[]>;

  // Presets (spec 5.4).

  readonly workspaces: () => Call<readonly string[]>;
  /** Workspaces with no workflow made from this preset key (in any status), oldest id first. */
  readonly workspacesWithout: (presetKey: string) => Call<readonly string[]>;
  /**
   * Archives the system workflows made from these preset keys, in one workspace or in every one
   * (null). Archived ones stay as they are. The number archived.
   */
  readonly archivePresetWorkflows: (
    presetKeys: readonly string[],
    workspaceId: string | null,
  ) => Call<number>;
  /** Writes the plan in one transaction; false when the workspace already has the preset key. */
  readonly materialize: (plan: MaterializePlan) => Call<boolean>;
  /** System workflows from this preset whose preset version is below `version`. */
  readonly outdatedPresetWorkflows: (
    presetKey: string,
    version: number,
  ) => Call<readonly WorkflowRow[]>;
  /** The newest revision; `applyPresetUpdate` takes the next one under its own lock. */
  readonly latestRevision: (workflowId: string) => Call<number>;
  readonly triggers: (workflowId: string) => Call<readonly StoredTrigger[]>;
  /**
   * Writes a preset update in one transaction, only while the workflow is still unchanged
   * (`customized_at` null and its preset version still `fromVersion`). The new version takes the
   * next revision under the workflow's row lock (a preview may have taken `plan.version.revision`
   * since), and a draft that differs from the active version (unpublished edits) is kept.
   */
  readonly applyPresetUpdate: (
    workflowId: string,
    fromVersion: number | null,
    plan: UpdatePlan,
    options?: LockedMerge,
  ) => Call<boolean>;
  /** Whether provisioning set this mark (a preset version or a retired list it worked through). */
  readonly provisionMarked: (mark: string) => Call<boolean>;
  /** Sets a provisioning mark for `seconds`. */
  readonly markProvisioned: (mark: string, seconds: number) => Call<void>;

  /**
   * Companies and contacts whose research is still open and that no live research run is about,
   * in creation order after `after`: the cut-over runs them again, page by page.
   */
  readonly pendingRecords: (
    limit: number,
    after?: { readonly createdAt: Date; readonly id: string } | null,
  ) => Call<readonly PendingRecord[]>;
  /**
   * The workspace's records of this kind (not archived) still `pending` with no run of their
   * research workflow about them: they waited for the workflow to be made.
   */
  readonly unresearchedRecords: (
    workspaceId: string,
    kind: "company" | "contact",
    limit: number,
  ) => Call<readonly PendingRecord[]>;
  /** Open records created before `before` with no live research run (the reaper's reconcile). */
  readonly staleRecords: (before: Date, limit: number) => Call<readonly StaleRecord[]>;
}

export class WorkflowStore extends Context.Service<WorkflowStore, WorkflowStoreService>()(
  "@comp/api/workflows/WorkflowStore",
) {
  /** The Postgres adapter over the shared pool, with provisioning marks in Redis. */
  static readonly layer = Layer.effect(
    WorkflowStore,
    Effect.gen(function* () {
      return pgWorkflowStore(yield* Postgres, yield* Kv, () =>
        createId(ID_PREFIXES.workflow_event),
      );
    }),
  );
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
