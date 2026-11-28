# 0042: The workflow editor reads its draft, versions and run details from Electric

**Status:** accepted (2026-11). Changes one line of [0038](0038-workflows.md) ("Live state comes
through Electric … without step code, run input, outputs, logs or batch items"). Follows the
pattern of [0037](0037-synced-memory-graph.md): what a page shows comes from a shape, not a
request.

## Context

The workflow list and run statuses sync through Electric, but four reads in the editor still go
through the API: the draft graph, the versions list, a record's "Workflow runs" and the run detail
(step output, log and wait state, batch records and output). When the `workflows` agent edits the
draft, the canvas changes only after the browser fetches the draft again. Step code and run input
must not reach the browser in a shape, and the step and batch outputs can be large.

## Decision

- **The draft syncs without its code.** `workflow` gets `draft_graph` (the draft as
  `WorkflowGraph`: every step's code removed, `hasCode` per step, exactly what the detail returns
  as `definition`), `draft_problems` (what must be fixed before publishing), `draft_differs` (the
  draft is not the active version) and `draft_revision` (bumped by every draft write). The
  workflow shape carries them; `draft_definition` never syncs.
- **One writer.** `apps/api/src/services/workflow-draft-columns.ts` gives every SQL statement that
  writes `draft_definition` or `active_version_id` its fragment, so the derived columns change in
  the same statement and the same txid. A test fails when other SQL writes those columns.
- **Columns are NOT NULL with defaults** (the empty graph, `[]`, `true`, `0`), so the browser never
  handles a null draft. Revision 0 marks a row from before these columns. The graph needs
  TypeScript (`graphOf`, `publishProblems`), which a migration's data transform cannot run, so the
  API derives such rows once at start, guarded by `draft_revision = 0`.
- **Versions sync without `definition`** (`/api/shapes/workflow-versions`, per workspace, preview
  versions included with `source = 'preview'`).
- **Run details sync per run.** `/api/shapes/workflow-run-steps?run=<id>` and
  `/api/shapes/workflow-run-items?run=<id>` hold one run's steps with `output`, `log` and
  `resume_state`, and its batches with `items` and `output`. The row filter binds the workspace and
  the run id on the server; a malformed run id gets 400. The workspace-wide step and batch shapes
  stay small.
- **Publish can name the revision.** `PublishWorkflow.draftRevision` refuses a draft that changed
  since the member reviewed it, as `draftVersion` does.

## Consequences

- Agent edits, undo, restore, reset and preset updates show on the canvas from the shape, live in
  every open tab. The editor drops the refetch after an agent edit.
- The API's GET endpoints stay: the agent reads the draft with code, version graphs and runs
  through them.
- `draft_differs` compares stored JSON (`IS DISTINCT FROM` on `jsonb`), as the preset update
  already did. The detail's `draftDiffers` compares decoded definitions; both store the draft
  through `definitionJson`, so they agree.
- Until the start pass runs after the migration, older rows sync the empty graph at revision 0.
