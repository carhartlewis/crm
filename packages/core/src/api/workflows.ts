import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { AgentUnavailable, Forbidden, Invalid, NoActiveWorkspace, NotFound } from "./errors.ts";
import {
  CreateWorkflow,
  PublishedWorkflow,
  PublishWorkflow,
  UpdateWorkflow,
  WorkflowDetail,
} from "./workflow-graph.ts";
import { TxId } from "./record-endpoints.ts";
import {
  BulkWorkflowAction,
  BulkWorkflowResult,
  WorkflowComparison,
  WorkflowVersionDetail,
  WorkflowVersionSummary,
} from "./workflow-versions.ts";
import {
  PreviewWorkflow,
  RunWorkflow,
  WorkflowRunDetail,
  WorkflowRunStarted,
  WorkflowSubjectRun,
} from "./workflow-runs.ts";
import { ChatHistory } from "./chats.ts";
import { Authentication } from "./authentication.ts";

/**
 * Workflows (spec 7, 8; ADR 0038). Runs, steps and items sync through the `WORKFLOW_*` shapes;
 * these endpoints are the writes and the reads that never sync: step code, versions, the compare
 * diff and a run's outputs and logs. Owners and admins change system workflows; any member
 * changes the workspace's own; everyone reads them and starts manual runs.
 */
export class WorkflowProblems extends Schema.TaggedError<WorkflowProblems>()(
  "WorkflowProblems",
  {
    message: Schema.String,
    /** What must be fixed first, each with where it is (`nodes[2].code`). */
    problems: Schema.Array(Schema.Struct({ path: Schema.String, message: Schema.String })),
    /**
     * True when the change touched a system check's locked parts (ADR 0057): its built-in step,
     * that step's edges, its triggers, its manual input or its name. No retry changes that.
     */
    locked: Schema.optionalKey(Schema.Boolean),
  },
  { httpApiStatus: 400 },
) {}

const WorkflowErrors = [
  NotFound,
  NoActiveWorkspace,
  Invalid,
  Forbidden,
  AgentUnavailable,
  WorkflowProblems,
];

const WorkflowIdParam = { id: Schema.String };

export class WorkflowsApi extends HttpApiGroup.make("workflows")
  .add(
    /** An empty draft; with `message`, its chat starts with the member's request. */
    HttpApiEndpoint.post("create", "/", {
      payload: CreateWorkflow,
      success: TxId,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.get("get", "/:id", {
      params: WorkflowIdParam,
      success: WorkflowDetail,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: WorkflowIdParam,
      payload: UpdateWorkflow,
      success: TxId,
      error: WorkflowErrors,
    }),
    /** One step's code, from the draft (the Code tab). */
    HttpApiEndpoint.get("stepCode", "/:id/steps/:key", {
      params: { id: Schema.String, key: Schema.String },
      success: Schema.Struct({ key: Schema.String, code: Schema.NullOr(Schema.String) }),
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.post("publish", "/:id/publish", {
      params: WorkflowIdParam,
      payload: PublishWorkflow,
      success: PublishedWorkflow,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.get("versions", "/:id/versions", {
      params: WorkflowIdParam,
      success: Schema.Array(WorkflowVersionSummary),
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.get("version", "/:id/versions/:versionId", {
      params: { id: Schema.String, versionId: Schema.String },
      success: WorkflowVersionDetail,
      error: WorkflowErrors,
    }),
    /** Makes a version the draft again; publish to make it active. */
    HttpApiEndpoint.post("restoreVersion", "/:id/versions/:versionId/restore", {
      params: { id: Schema.String, versionId: Schema.String },
      success: TxId,
      error: WorkflowErrors,
    }),
    /** A system workflow's draft (or active version, `?against=active`) against its preset. */
    HttpApiEndpoint.get("compare", "/:id/compare", {
      params: WorkflowIdParam,
      query: { against: Schema.optional(Schema.Literals(["draft", "active"])) },
      success: WorkflowComparison,
      error: WorkflowErrors,
    }),
    /** Reset to default: the preset becomes the active version and the draft. */
    HttpApiEndpoint.post("reset", "/:id/reset", {
      params: WorkflowIdParam,
      success: TxId,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.post("pause", "/:id/pause", {
      params: WorkflowIdParam,
      success: TxId,
      error: WorkflowErrors,
    }),
    /** Starts runs again: a paused, suspended or archived workflow with an active version. */
    HttpApiEndpoint.post("resume", "/:id/resume", {
      params: WorkflowIdParam,
      success: TxId,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.post("archive", "/:id/archive", {
      params: WorkflowIdParam,
      success: TxId,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.post("bulk", "/bulk", {
      payload: BulkWorkflowAction,
      success: BulkWorkflowResult,
      error: WorkflowErrors,
    }),
    /** Run now: a manual run of the active version. */
    HttpApiEndpoint.post("run", "/:id/runs", {
      params: WorkflowIdParam,
      payload: RunWorkflow,
      success: WorkflowRunStarted,
      error: WorkflowErrors,
    }),
    /** A preview of the draft: reads are real, writes are recorded as "would do". */
    HttpApiEndpoint.post("preview", "/:id/preview", {
      params: WorkflowIdParam,
      payload: PreviewWorkflow,
      success: WorkflowRunStarted,
      error: WorkflowErrors,
    }),
    HttpApiEndpoint.get("runDetail", "/:id/runs/:runId", {
      params: { id: Schema.String, runId: Schema.String },
      success: WorkflowRunDetail,
      error: WorkflowErrors,
    }),
    /**
     * Stops a run: no new steps or items start; running ones finish. `txid` is the write to await
     * on the run's shape; null when nothing changed (`canceled: false`, the run had ended).
     */
    HttpApiEndpoint.post("cancelRun", "/:id/runs/:runId/cancel", {
      params: { id: Schema.String, runId: Schema.String },
      success: Schema.Struct({ canceled: Schema.Boolean, txid: Schema.NullOr(Schema.Number) }),
      error: WorkflowErrors,
    }),
    /** A record's workflow runs: `company`, `contact`, `deal`, `user` or `field`. */
    HttpApiEndpoint.get("subjectRuns", "/subjects/:kind/:subjectId/runs", {
      params: { kind: Schema.String, subjectId: Schema.String },
      success: Schema.Array(WorkflowSubjectRun),
      error: WorkflowErrors,
    }),
    /** The caller's chat with the `workflows` agent: its session and saved events. */
    HttpApiEndpoint.get("chat", "/:id/chat", {
      params: WorkflowIdParam,
      success: ChatHistory,
      error: WorkflowErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/workflows") {}
