import { Schema } from "effect";

export const WorkflowProblem = Schema.Struct({ path: Schema.String, message: Schema.String });

const WorkflowPort = Schema.Struct({ name: Schema.String, description: Schema.String });

/** A step as the editor shows it: its definition without code, and whether it has code. */
export const WorkflowGraphNode = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  label: Schema.String,
  /** `read`, `process`, `write`, `notify`, `agent`, `wait`, or `builtin` for a check's own step. */
  kind: Schema.String,
  inputs: Schema.Array(WorkflowPort),
  outputs: Schema.Array(WorkflowPort),
  tools: Schema.Array(
    Schema.Struct({
      kind: Schema.String,
      tool: Schema.optional(Schema.String),
      connectionId: Schema.optional(Schema.String),
      access: Schema.optional(Schema.String),
    }),
  ),
  agent: Schema.NullOr(
    Schema.Struct({
      skill: Schema.String,
      task: Schema.String,
      returns: Schema.Array(
        Schema.Struct({ name: Schema.String, type: Schema.String, description: Schema.String }),
      ),
      permissionMode: Schema.String,
      timeout: Schema.optional(Schema.String),
    }),
  ),
  each: Schema.NullOr(
    Schema.Struct({
      from: Schema.String,
      batch: Schema.Number,
      maxItems: Schema.Number,
      failWhen: Schema.String,
    }),
  ),
  hasCode: Schema.Boolean,
  /** A check's built-in step (ADR 0057): what the API runs. Locked; shown with "Built in". */
  builtin: Schema.optionalKey(Schema.Struct({ action: Schema.String })),
});

/** A definition without step code: steps, edges, triggers and the manual input. */
export const WorkflowGraph = Schema.Struct({
  nodes: Schema.Array(WorkflowGraphNode),
  edges: Schema.Array(Schema.Struct({ from: Schema.String, to: Schema.String })),
  /** `{ type: "event", event, enabled }` or `{ type: "schedule", schedule, enabled }`. */
  triggers: Schema.Array(Schema.Unknown),
  manual: Schema.NullOr(Schema.Unknown),
});

export type WorkflowGraph = typeof WorkflowGraph.Type;

/** One workflow as the editor opens it. */
export const WorkflowDetail = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  /** `draft`, `active`, `paused` or `archived`. */
  status: Schema.String,
  /** `repeated_failures` or `publisher_left` while suspended. */
  suspendedReason: Schema.NullOr(Schema.String),
  system: Schema.Boolean,
  presetKey: Schema.NullOr(Schema.String),
  presetVersion: Schema.NullOr(Schema.Number),
  /** The newer preset version a changed system workflow could take (Compare, Reset to default). */
  presetUpdate: Schema.NullOr(Schema.Number),
  customized: Schema.Boolean,
  /** Whether the caller may change it (owners and admins only for a system workflow). */
  canEdit: Schema.Boolean,
  activeRevision: Schema.NullOr(Schema.Number),
  /** The draft is not the active version: "Publish changes". */
  draftDiffers: Schema.Boolean,
  /** The draft's fingerprint: publish sends it back, and a draft that changed since is refused. */
  draftVersion: Schema.optional(Schema.String),
  /**
   * The synced `workflow.draft_revision` (ADR 0042), bumped by every draft write. Publish takes it
   * as `draftRevision` in place of `draftVersion` when the editor reads the draft from the shape.
   */
  draftRevision: Schema.optional(Schema.Number),
  definition: WorkflowGraph,
  /** What must be fixed before the draft can publish. */
  problems: Schema.Array(WorkflowProblem),
});

export type WorkflowDetail = typeof WorkflowDetail.Type;

export const CreateWorkflow = Schema.Struct({
  /** Made in the browser: `createId(ID_PREFIXES.workflow)`. */
  id: Schema.String,
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  /** The member's request: the first message of the workflow's chat. */
  message: Schema.optional(Schema.String.check(Schema.isMaxLength(20_000))),
});

export const UpdateWorkflow = Schema.Struct({
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
});

export const PublishWorkflow = Schema.Struct({
  note: Schema.String,
  /** The `draftVersion` the member reviewed; publish refuses a draft that changed since. */
  draftVersion: Schema.optional(Schema.String),
  /** Or the synced `draft_revision` the member reviewed (ADR 0042), with the same rule. */
  draftRevision: Schema.optional(Schema.Number),
});

export const PublishedWorkflow = Schema.Struct({ txid: Schema.Number, revision: Schema.Number });
