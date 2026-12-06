import type { JsonValue } from "@comp/workflows/json";
import type { StepStatus } from "@comp/workflows/graph";
import type {
  ItemStatusValue,
  RunStatusValue,
  RunTriggerType,
  SuspendedReason,
} from "@comp/workflows/model";
import type { QueryResultRow } from "pg";
import type {
  CreatedRun,
  ItemRow,
  RunRow,
  StepRow,
  TriggerRow,
  VersionRow,
  WorkflowRow,
} from "./rows.ts";

/**
 * The workflow tables' rows as `pg` reads them (snake_case; `timestamptz` as `Date`, `jsonb` as
 * JSON), and their camelCase store rows.
 */

export interface WorkflowDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly owner_kind: string;
  readonly preset_key: string | null;
  readonly preset_version: number | null;
  readonly customized_at: Date | null;
  readonly status: WorkflowRow["status"];
  readonly draft_definition: JsonValue | null;
  readonly active_version_id: string | null;
  readonly concurrency: number;
  readonly consecutive_failures: number;
  readonly suspended_reason: SuspendedReason | null;
}

export interface VersionDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly workflow_id: string;
  readonly revision: number;
  readonly definition: JsonValue;
  readonly source: string;
  readonly published_by: string | null;
}

export interface TriggerDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly workflow_id: string;
  readonly type: string;
  readonly config: JsonValue;
  readonly enabled: boolean;
  readonly next_run_at: Date | null;
}

export interface RunDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly workflow_id: string;
  readonly version_id: string;
  readonly trigger_type: RunTriggerType;
  readonly event_id: string | null;
  readonly trigger_id: string | null;
  readonly scheduled_slot: Date | null;
  readonly request_key: string | null;
  readonly dedupe_key: string | null;
  readonly input: JsonValue | null;
  readonly subject_kind: string | null;
  readonly subject_id: string | null;
  readonly status: RunStatusValue;
  readonly skipped_reason: string | null;
  readonly error: string | null;
  readonly started_by: string | null;
  readonly acts_as: string | null;
  readonly driver: string;
  readonly created_at: Date;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
}

export interface StepDbRow extends QueryResultRow {
  readonly id: string;
  readonly run_id: string;
  readonly node_key: string;
  readonly node_name: string;
  readonly status: StepStatus;
  readonly output: JsonValue | null;
  readonly error: string | null;
  readonly would_do: JsonValue | null;
  readonly log: string | null;
  readonly attempt: number;
  readonly resume_at: Date | null;
  readonly resume_state: JsonValue | null;
  readonly eve_session_id: string | null;
  readonly lease_until: Date | null;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
}

export interface ItemDbRow extends QueryResultRow {
  readonly id: string;
  readonly run_id: string;
  readonly node_key: string;
  readonly index: number;
  readonly items: JsonValue;
  readonly status: ItemStatusValue;
  readonly output: JsonValue | null;
  readonly error: string | null;
  readonly attempt: number;
  readonly eve_session_id: string | null;
  readonly lease_until: Date | null;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
}

export interface CreatedDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly workflow_id: string;
  readonly event_id: string | null;
}

export const workflowOf = (row: WorkflowDbRow): WorkflowRow => ({
  id: row.id,
  workspaceId: row.workspace_id,
  ownerKind: row.owner_kind === "system" ? "system" : "workspace",
  presetKey: row.preset_key,
  presetVersion: row.preset_version,
  customizedAt: row.customized_at,
  status: row.status,
  draftDefinition: row.draft_definition,
  activeVersionId: row.active_version_id,
  concurrency: row.concurrency,
  consecutiveFailures: row.consecutive_failures,
  suspendedReason: row.suspended_reason,
});

export const versionOf = (row: VersionDbRow): VersionRow => ({
  id: row.id,
  workspaceId: row.workspace_id,
  workflowId: row.workflow_id,
  revision: row.revision,
  definition: row.definition,
  source: row.source,
  publishedBy: row.published_by,
});

export const triggerOf = (row: TriggerDbRow): TriggerRow => ({
  id: row.id,
  workspaceId: row.workspace_id,
  workflowId: row.workflow_id,
  type: row.type === "schedule" ? "schedule" : "event",
  config: row.config,
  enabled: row.enabled,
  nextRunAt: row.next_run_at,
});

export const runOf = (row: RunDbRow): RunRow => ({
  id: row.id,
  workspaceId: row.workspace_id,
  workflowId: row.workflow_id,
  versionId: row.version_id,
  triggerType: row.trigger_type,
  eventId: row.event_id,
  triggerId: row.trigger_id,
  scheduledSlot: row.scheduled_slot,
  requestKey: row.request_key,
  dedupeKey: row.dedupe_key,
  input: row.input,
  subjectKind: row.subject_kind,
  subjectId: row.subject_id,
  status: row.status,
  skippedReason: row.skipped_reason,
  error: row.error,
  startedBy: row.started_by,
  actsAs: row.acts_as,
  driver: row.driver === "hub" || row.driver === "scans" ? row.driver : "engine",
  createdAt: row.created_at,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

export const stepOf = (row: StepDbRow): StepRow => ({
  id: row.id,
  runId: row.run_id,
  nodeKey: row.node_key,
  nodeName: row.node_name,
  status: row.status,
  output: row.output,
  error: row.error,
  wouldDo: row.would_do,
  log: row.log,
  attempt: row.attempt,
  resumeAt: row.resume_at,
  resumeState: row.resume_state,
  eveSessionId: row.eve_session_id,
  leaseUntil: row.lease_until,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

export const itemOf = (row: ItemDbRow): ItemRow => ({
  id: row.id,
  runId: row.run_id,
  nodeKey: row.node_key,
  index: row.index,
  items: row.items,
  status: row.status,
  output: row.output,
  error: row.error,
  attempt: row.attempt,
  eveSessionId: row.eve_session_id,
  leaseUntil: row.lease_until,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

export const createdOf = (row: CreatedDbRow): CreatedRun => ({
  id: row.id,
  workspaceId: row.workspace_id,
  workflowId: row.workflow_id,
  eventId: row.event_id,
});
