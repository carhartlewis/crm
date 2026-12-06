import type { JsonValue } from "@comp/workflows/json";
import type { StepStatus } from "@comp/workflows/graph";
import type {
  ItemStatusValue,
  RunStatusValue,
  RunTriggerType,
  SuspendedReason,
  WorkflowStatusValue,
} from "@comp/workflows/model";

/** The rows the workflow store reads and writes (spec 7), as `WorkflowStore` hands them out. */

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
