import { ID_PREFIXES, isRecordId } from "@comp/core/ids";
import type { SyncSpec } from "./electric-proxy.ts";

/**
 * One workspace's workflows (ADR 0038), without `draft_definition`: the draft holds step code. The
 * editor draws `draft_graph` instead, the draft without code, with its problems, whether it differs
 * from the active version and its revision (ADR 0042). A step's code loads through the API.
 */
export function workflowsSync(workspaceId: string): SyncSpec {
  return {
    table: "workflow",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "owner_kind",
      "preset_key",
      "preset_version",
      "customized_at",
      "name",
      "description",
      "status",
      "draft_graph",
      "draft_problems",
      "draft_differs",
      "draft_revision",
      "active_version_id",
      "concurrency",
      "consecutive_failures",
      "suspended_reason",
      "created_by",
      "created_at",
      "updated_at",
    ],
  };
}

/**
 * The published versions of one workspace's workflows (ADR 0042), without `definition`: it holds
 * step code. Preview versions are in the shape too (`source = 'preview'`); the versions list
 * leaves them out. A version's graph loads through the API.
 */
export function workflowVersionsSync(workspaceId: string): SyncSpec {
  return {
    table: "workflow_version",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "workflow_id",
      "revision",
      "source",
      "published_by",
      "note",
      "created_at",
    ],
  };
}

/** The triggers of one workspace's workflows: the list's "starts when" and "next run". */
export function workflowTriggersSync(workspaceId: string): SyncSpec {
  return { table: "workflow_trigger", where: "workspace_id = $1", params: [workspaceId] };
}

/**
 * One workspace's workflow runs, without `input`: a manual run's input and an event run's event
 * load with the run's details.
 */
export function workflowRunsSync(workspaceId: string): SyncSpec {
  return {
    table: "workflow_run",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "workflow_id",
      "version_id",
      "trigger_type",
      "event_id",
      "trigger_id",
      "scheduled_slot",
      "request_key",
      "dedupe_key",
      "subject_kind",
      "subject_id",
      "status",
      "skipped_reason",
      "error",
      "started_by",
      "acts_as",
      "created_at",
      "started_at",
      "finished_at",
    ],
  };
}

/**
 * The steps of one workspace's runs, without `output`, `resume_state` and `log`: they can be
 * large, and the step detail reads them through the API when it opens.
 */
export function workflowStepRunsSync(workspaceId: string): SyncSpec {
  return {
    table: "workflow_step_run",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "run_id",
      "node_key",
      "node_name",
      "status",
      "error",
      "would_do",
      "attempt",
      "resume_at",
      "eve_session_id",
      "lease_until",
      "created_at",
      "started_at",
      "finished_at",
    ],
  };
}

/**
 * The batches of one workspace's `each` steps, without `items` and `output`: the status of each
 * batch is enough for "Filled 120 of 480"; the records and answers load with the run.
 */
export function workflowStepItemsSync(workspaceId: string): SyncSpec {
  return {
    table: "workflow_step_item",
    where: "workspace_id = $1",
    params: [workspaceId],
    columns: [
      "id",
      "workspace_id",
      "run_id",
      "node_key",
      "index",
      "status",
      "error",
      "attempt",
      "eve_session_id",
      "lease_until",
      "created_at",
      "started_at",
      "finished_at",
    ],
  };
}

/**
 * The run a one-run shape is about, from `?run=`: a workflow run id, or null. The shape's row
 * filter also binds the workspace, so a run of another workspace has no rows.
 */
export function runIdOf(query: URLSearchParams): string | null {
  const run = query.get("run");

  return run !== null && isRecordId(ID_PREFIXES.workflow_run, run) ? run : null;
}

/**
 * Every step of one run, with `output`, `log` and `resume_state` (ADR 0042): what the run detail
 * shows, live while the run goes on. Opened while someone looks at the run, so the workspace-wide
 * step shape can stay small.
 */
export function workflowRunStepsSync(workspaceId: string, runId: string): SyncSpec {
  return {
    table: "workflow_step_run",
    where: "workspace_id = $1 AND run_id = $2",
    params: [workspaceId, runId],
    columns: [
      "id",
      "workspace_id",
      "run_id",
      "node_key",
      "node_name",
      "status",
      "output",
      "error",
      "would_do",
      "log",
      "attempt",
      "resume_at",
      "resume_state",
      "eve_session_id",
      "lease_until",
      "created_at",
      "started_at",
      "finished_at",
    ],
  };
}

/** Every batch of one run's `each` steps, with its records (`items`) and `output` (ADR 0042). */
export function workflowRunItemsSync(workspaceId: string, runId: string): SyncSpec {
  return {
    table: "workflow_step_item",
    where: "workspace_id = $1 AND run_id = $2",
    params: [workspaceId, runId],
    columns: [
      "id",
      "workspace_id",
      "run_id",
      "node_key",
      "index",
      "items",
      "status",
      "output",
      "error",
      "attempt",
      "eve_session_id",
      "lease_until",
      "created_at",
      "started_at",
      "finished_at",
    ],
  };
}
