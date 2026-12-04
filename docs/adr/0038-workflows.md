# 0038: Workflows

**Status:** accepted (2026-11). Supersedes in part [0025](0025-records-fill-themselves.md),
[0030](0030-research-queue.md) and [0031](0031-research-slots-per-kind.md): research and "Fill the
rest" are now system workflows on the `workflows` queue. Superseded in part by
[0054](0054-compliance-hub.md) (dispatch leaves the engine) and
[0057](0057-core-checks-are-system-workflows.md): check presets are built in `apps/api`,
provisioning runs in the hub, and a check's runs are driven by the API. Spec:
`.scratch/workflows/spec.md`.

## Context

Members want automations like comp-neo's: when something happens in the CRM, or on a schedule, do
a set of steps that an agent writes for them. They also want to see and change what the CRM does
by itself. Research was a fixed path in the API (`Research`, the `research` BullMQ queue, slots per
kind, the `research-settle` hook and a sweep). Members could not see its steps, change them or add
to them. "Fill the rest" was one long agent session for every empty record: it had no progress, no
resume and no cost check, and a second press a minute later started a second full fill.

## Decision

- **A workflow is a graph of steps with triggers and versions.** The definition
  (`@crm/workflows/definition`, Effect `Schema`) holds the nodes, the edges, the triggers and the
  manual input, so each version keeps its own triggers. A workflow has a draft and at most one
  active version. Versions are immutable rows in `workflow_version` with the step code as text
  (64 KB per step), so there is no code store. Triggers are events from a fixed catalog
  (`@crm/workflows/events`), schedules (at most once per 15 minutes), or a manual run. A draft with
  no enabled trigger and no manual block cannot be published.
- **Code steps run in eve sandboxes, with no model.** The engine POSTs each code step to the
  `workflows` agent (`/eve/workflows/v1/steps/run` when deployed, `/eve/v1/steps/run` from
  `eve dev`; `AGENT_PROXY_SECRET` only). The channel route
  calls `invokeTool("run_step", …)` with the key `<runId>:<nodeKey>[:<itemIndex>]`, so each step
  and each `each` item has its own sandbox. The tool writes the runner from `@crm/workflows/runner`
  and the step file, and runs `bun` with a 5-minute limit. The sandbox can reach only the API host,
  and goes back to `deny-all` after each run.
- **Agent steps are `crm` agent sessions.** An agent step has no code. The engine starts a `crm`
  session with the step's skill, its task, Auto permissions (Plan in a preview), an
  `outputSchema` built from the step's `returns`, and the create-once key
  `wf:<runId>:<nodeKey>[:<index>]:<attempt>`. The `workflow-settle` hook calls
  `/api/agent/workflows/settle` when the turn settles or pauses. Facts still apply through
  `factOutcome` (0025).
- **Our own BullMQ is the engine.** One queue, `workflows`, in the API process (`WorkflowEngine`),
  on Bun's `RedisClient` through `createBunRedisClient`. Its jobs are `dispatch` (events from the
  `workflow_event` outbox, written in the same transaction as the change), `schedule-tick`, `run`,
  `reaper` and `provision`. All run state is in Postgres; BullMQ `attempts` stay at 1. No
  Trigger.dev.
- **Slots are per workflow.** A run holds a slot in `crm:workflow:slots:<workspace>:<workflow>`
  up to `workflow.concurrency` (default 5), under a global limit (`WORKFLOWS_CONCURRENCY`, default
  1000). An agent step keeps its slot until its lease ends. The reaper ends agent steps past their
  lease, wakes idle waiting runs, re-queues lost runs, and suspends a workflow after 10 failed runs
  in a row (`repeated_failures`).
- **A run acts as a member.** A run acts as the publisher of its version (`published_by`), who
  must still be a member when the run starts. If the publisher left, the run fails and the
  workflow is suspended (`publisher_left`) until someone publishes it again. A preset version has
  no publisher, so its runs act as the event's actor, with the workspace owner as the fallback. A
  preview acts as the member who started it.
- **System workflows are presets in code.** `packages/workflows/src/presets` holds each preset's
  key, version, name, concurrency and definition. `provision` materializes missing presets into each
  workspace as real workflows (`owner_kind = system`), and moves unchanged ones
  (`customized_at` null) to a newer preset version. A changed one shows "update available" with
  Compare and Reset to default. Raise a preset's version on every change, or no workspace gets it.
- **Research and Fill the rest are system workflows.** `research-company` (concurrency 25),
  `research-contact` (10) and `research-deal` (2) start on `<kind>.created`: a `load` code step,
  a `research` agent step with the `research-<kind>` skill, and an `announce` step that emits
  `<kind>.researched`. `fill-field` (concurrency 3) has a manual trigger only, with the input
  `{ field_id, refill }`: a `plan` code step, a `fill` agent step with `each` (batches of 10, at
  most 2000 records) and a `report` step that emits `field.filled`. A fill resumes at the first
  unfinished batch, one field has one live run (`dedupe_key field:<id>`), and the button first asks
  `GET /api/fields/:id/fill/estimate`.
- **The engine owns `enrichment_status`.** For any workflow whose preset key is `research-*`, the
  engine copies the run status to the subject record (`queued` → `pending`, `running` or `waiting`
  → `running`, `succeeded` → `complete` or `skipped`, `failed` → `failed`, `canceled` → `skipped`).
  A paused or archived research workflow gives `skipped`. Step code never writes the status, so an
  edited preset cannot leave a record at `pending`. The UI still reads only `enrichment_status`
  through Electric (0030).
- **Step tokens are scoped to one step and its grants.** For each code step execution the engine
  mints a `crm1.` token (`@crm/core/auth/agent-token`) with origin `workflow` and the claim
  `step: { runId, nodeKey, itemIndex, attempt, grants, preview }`, valid for the step's limit plus
  1 minute (6 minutes, `LIMITS.stepTokenMs`). The runner reads it from `in.json`, deletes the
  file, and freezes its headers and `fetch` before the step code loads. Step code reaches the CRM
  only through
  `/api/agent/workflows/step-tool`, which accepts only step tokens; every other route refuses them.
  A tool outside the grants answers `not_granted`. A retried write sends the same `seq`, and the
  API replays the first answer for the same run, step, item, attempt and `seq`.
- **Previews go through the gateway.** A preview runs the draft, saved as a `workflow_version` row
  with `source = 'preview'` (never active, not in the versions list). Reads are real. A tool whose
  annotation lacks `readOnlyHint: true` counts as a write: the step-tool route answers it with a
  stub and records it as "would do". The gateway enforces this, so step code cannot get around it.
  Previews drop `crm.emit` events. An `each` step previews 3 batches.
- **Owners and admins edit system workflows.** Only they can edit, rename, publish, pause, resume,
  archive or reset a system workflow. Other members can read it, see its runs and start a manual
  run. Any member can edit a workspace workflow. The API checks this on every write route; the
  `workflows` agent's tools answer `forbidden` and say that an owner or admin must make the change.
- **An agent writes, tests and publishes the code.** The `workflows` eve agent sits in a chat
  beside the workflow (one `workflow_chat` session per workflow and member). Browsers reach it only
  through `/api/workflows/:id/agent/*`, which sends `x-crm-workflow-id`; a session refuses a
  different workflow. Its tools call `/api/agent/workflows/:id/*` with an origin
  `workflow-editor` token bound to that one workflow (`record: { kind: "workflow", id }`); the
  API refuses a token for another workflow. Step code can never start a workflow
  (`crm__start_workflow` is closed to steps). The agent typechecks step code with `bun check`
  against the generated `@crm/workflows/sdk` types, starts previews, reads the result with
  `get_run` (`waitSeconds`), and publishes only after the member approves.
- **`apps/agent` is an eve workspace.** `agents/crm` is the chat and research agent and
  `agents/workflows` is the workflow agent. Deployed, they are named mounts (`/eve/crm/v1/*`,
  `/eve/workflows/v1/*`); in `turbo dev` they are ports 2000 and 2011. The API joins paths with
  `agentRoute` (`AGENT_URL`, `WORKFLOWS_AGENT_URL`).
- **Live state comes through Electric.** Shapes for `workflow`, `workflow_trigger`,
  `workflow_run`, `workflow_step_run` and `workflow_step_item`, without step code, run input,
  outputs, logs or batch items. Never poll the queue.

## What this supersedes

- **0025:** the `Research` service that starts a background session for each new record, and
  "Fill the rest" as one session. Both are now system workflow runs. The fact rules, Jev, and
  photos from context.dev stay.
- **0030:** the `research` queue, one job per session, the `research-settle` hook and
  `/api/agent/research/settle`, the 30-minute slot lease and the sweep. Runs are on the
  `workflows` queue, `workflow-settle` frees slots, and the reaper replaces the sweep. The status
  rule (Postgres keeps it, Electric shows it, never poll) stays.
- **0031:** slots per kind and the `RESEARCH_*_CONCURRENCY` settings. Each workflow has its own
  slots (`workflow.concurrency`); the research presets keep 25, 10 and 2, and fills get 3.

## Consequences

- Members see research as a workflow and can change it, for example to add a step after
  `research`. Owners and admins carry the risk of a broken edit; the status mirror keeps records
  correct whatever they do.
- Preset drift is the cost comp-neo paid: changed system workflows stop taking preset updates
  until someone resets them. We keep system workflows to the flows members care about.
- A preview is only as correct as the tool annotations. A write tool marked `readOnlyHint` would
  run for real in a preview.
- On startup this branch's API empties the old `research` queue and starts a manual research run
  for every company or contact still `pending` or `running`.
- Deals have no `enrichment_status` column, so the mirror does not write deals.
- A token is inside the sandbox, which comp-neo avoids with a network proxy. We accept it because
  it is scoped to one step and its grants and lasts minutes.
- Nothing yet tells a publisher when a workflow is suspended (the spec asks for it).
