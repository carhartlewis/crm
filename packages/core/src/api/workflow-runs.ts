import { Schema } from "effect";

/** A manual run: `requestKey` is made per press, so a double press starts one run. */
export const RunWorkflow = Schema.Struct({
  requestKey: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  /** The manual input, when the workflow declares one. */
  input: Schema.optional(Schema.JsonObject),
});

export const PreviewWorkflow = Schema.Struct({
  input: Schema.optional(Schema.JsonObject),
});

export const WorkflowRunStarted = Schema.Struct({
  runId: Schema.String,
  existing: Schema.Boolean,
});

export const WorkflowStepItemDetail = Schema.Struct({
  index: Schema.Number,
  status: Schema.String,
  /** The batch: record ids, as the plan step listed them. */
  items: Schema.Unknown,
  output: Schema.Unknown,
  error: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
});

export const WorkflowStepRunDetail = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  status: Schema.String,
  output: Schema.Unknown,
  error: Schema.NullOr(Schema.String),
  wouldDo: Schema.Unknown,
  log: Schema.NullOr(Schema.String),
  resumeState: Schema.Unknown,
  resumeAt: Schema.NullOr(Schema.String),
  attempt: Schema.Number,
  sessionId: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
  /** An `each` step's batches, in index order; empty for other steps. */
  items: Schema.Array(WorkflowStepItemDetail),
});

/** One run with what never syncs: inputs, outputs, logs and wait state. */
export const WorkflowRunDetail = Schema.Struct({
  id: Schema.String,
  workflowId: Schema.String,
  versionId: Schema.String,
  status: Schema.String,
  triggerType: Schema.String,
  input: Schema.Unknown,
  error: Schema.NullOr(Schema.String),
  skippedReason: Schema.NullOr(Schema.String),
  startedBy: Schema.NullOr(Schema.String),
  subjectKind: Schema.NullOr(Schema.String),
  subjectId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  startedAt: Schema.NullOr(Schema.String),
  finishedAt: Schema.NullOr(Schema.String),
  steps: Schema.Array(WorkflowStepRunDetail),
});

/** A record's workflow runs, newest first (record history, spec 8.9). */
export const WorkflowSubjectRun = Schema.Struct({
  id: Schema.String,
  workflowId: Schema.String,
  workflowName: Schema.String,
  status: Schema.String,
  triggerType: Schema.String,
  error: Schema.NullOr(Schema.String),
  skippedReason: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
});
