import { Schema } from "effect";
import { WorkflowGraph } from "./workflow-graph.ts";

/** One published version, newest first. Preview runs' versions are never listed. */
export const WorkflowVersionSummary = Schema.Struct({
  id: Schema.String,
  revision: Schema.Number,
  /** `member`, `preset` or `preset_reset`. */
  source: Schema.String,
  publishedBy: Schema.NullOr(Schema.String),
  publishedByName: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  active: Schema.Boolean,
});

export const WorkflowVersionDetail = Schema.Struct({
  ...WorkflowVersionSummary.fields,
  definition: WorkflowGraph,
});

/** One step in the compare view: its state and a line diff of its code. */
export const WorkflowStepComparison = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  /** `added`, `removed`, `changed` or `same`. */
  status: Schema.String,
  /** Settings other than the code changed (name, grants, inputs, agent settings). */
  settingsChanged: Schema.Boolean,
  /** Unified-style lines: `+ `, `- ` or `  ` then the line. Empty when the code is the same. */
  codeDiff: Schema.String,
});

/** A system workflow against its preset (Compare, spec 8.7). */
export const WorkflowComparison = Schema.Struct({
  presetKey: Schema.String,
  presetVersion: Schema.Number,
  /** What was compared: the draft or the active version. */
  against: Schema.String,
  steps: Schema.Array(WorkflowStepComparison),
  edgesChanged: Schema.Boolean,
  triggersChanged: Schema.Boolean,
  manualChanged: Schema.Boolean,
  same: Schema.Boolean,
});

export const BulkWorkflowAction = Schema.Struct({
  action: Schema.Literals(["pause", "resume", "archive"]),
  ids: Schema.Array(Schema.String).check(Schema.isMaxLength(200)),
});

export const BulkWorkflowResult = Schema.Struct({
  txid: Schema.Number,
  /** The workflows that changed. */
  done: Schema.Array(Schema.String),
  /** The ones left as they were, and why. */
  skipped: Schema.Array(Schema.Struct({ id: Schema.String, message: Schema.String })),
});
