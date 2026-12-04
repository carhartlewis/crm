# 0054: The compliance hub

**Status:** proposed (2026-12). Supersedes in part [0038](0038-workflows.md): dispatch leaves the
workflow engine, the event catalog gets payloads, dedupe keys and a depth, and the system
preset list becomes empty. Builds on
[0012](0012-electric-sync-behind-the-api.md), [0016](0016-prefixed-record-ids.md),
[0037](0037-synced-memory-graph.md) and [0042](0042-workflow-editor-reads-synced-drafts-and-runs.md).
The product decision is [0053](0053-comp-ai-compliance-platform.md). **Superseded in part by
[0057](0057-core-checks-are-system-workflows.md):** core checks are system workflows;
`SYSTEM_PRESETS` holds the 13 checks; provisioning runs in the hub. Spec:
`.scratch/compliance-hub/spec.md`.

## Context

When a module changes, a compliance platform must update controls, evidence, tasks, risks and
the trust center for every framework. comp-neo (at `d1ecc95`) connects each module by hand:

- Evidence starts in four ways: bus to task (risk, vendor, cloud), a direct API trigger
  (awareness courses), a flag plus a cron (policies), and a call inside the transaction (pentest,
  departures).
- Each evidence job is wired in about five places: a code list, a job constant, a coverage row,
  a subscriber file and a sweep (`packages/framework-provisioning/src/system-evidence-coverage.ts`).
- The trust center has its own outbox: about 11 database triggers and a 5-minute sweep.

comp-neo's cloud scan evidence shows the cost. Jev links a cloud issue to a control
(`CloudIssueControl`, written in `apps/trigger/src/cloud-scans/classification.ts`). The evidence
ignores that link
and matches 11 fixed regexes against `checkId service`
(`packages/framework-provisioning/src/cloud-security.ts`). It writes one monthly "scan pass"
proof, not fix proof. It opens no task for the control owner. A high or critical issue marked
`wont_fix` counts until a scan proves it absent, which never occurs for an accepted issue. No row
links the issue to `RiskAcceptance`.

This repo has one outbox, `workflow_event`, with ids only. Its one consumer is the engine's
`dispatch` (`apps/api/src/services/workflow-engine.ts`). `claimEvents` marks every claimed event
processed, matched or not (`workflow-store-pg.ts`). The engine starts only with
`AGENT_PROXY_SECRET`. The only direct job that is not a workflow is `memory-copy`
(`memory-copy-bullmq.ts`).

comp-neo runs its core checks as direct jobs and has no system workflow (`SYSTEM_PRESETS = []`,
`packages/workflows/presets/index.ts`). This repo still runs research, fill and contact sync as
system workflows (`packages/workflows/src/presets.ts`). This decision moves every core check to a
direct job, as in comp-neo.

## Decision

- **One outbox and one catalog.** `workflow_event` stays the outbox and keeps its name. It gets
  `payload`, `dedupe_key`, `depth` and `cause_event_id`. The catalog moves from
  `@comp/workflows/events` to `@comp/core/events`, with one Effect `Schema` per event type.
  `@comp/workflows/events` re-exports it. A payload holds ids and fixed codes only; listeners read
  current rows by id.
- **Events go in the same transaction as the change.** API writes call `RecordTx.event` or
  `Hub.record(tx, …)`. `recordNow` stays only for writes outside our transactions, such as the
  better-auth member hook.
- **The hub owns dispatch.** A new `Hub` service in `apps/api` replaces `WorkflowEvents`. It owns
  the outbox, `wake()` and a new BullMQ queue, `hub`, and it runs without `AGENT_PROXY_SECRET`.
  In one transaction, dispatch claims a page of events, plans workflow runs, inserts one
  `hub_delivery` row per matched listener, and sets `processed_at`.
- **Run planning leaves the engine.** `planEvent` is now a closure in an engine that exists only
  with `AGENT_PROXY_SECRET`. It moves with `stepRows` to a pure module, `workflow-plan.ts`, that
  takes `newId`. The store exports `insertRunRows`. A small `WorkflowQueue` service owns the
  `workflows` queue and its jobs, and `Hub` and `WorkflowEngine` both use it. After its claim
  commits, the hub queues the `run` jobs. With the engine off, the runs stay `queued`, and the
  reaper queues them when the engine starts. `mirrorWithoutRun` goes with the research presets.
- **Every core check is a direct background job.** Core checks are the hub listeners, scheduled
  and on-demand vendor scans, vendor report reads, policy drift detection, people checks, evidence
  and the clock. Each one runs as a direct BullMQ job in `apps/api`, never as a system workflow.
  Only the policy drift draft needs the agent. Every other core check runs when the agent is off.
  (Superseded in part by [0057](0057-core-checks-are-system-workflows.md): each delivery is also
  a run of the check's system workflow.)
- **The system preset list is empty.** `SYSTEM_PRESETS = []`, as in comp-neo. The CRM research,
  fill and contact sync presets retire (0053). The preset mechanism stays for a later need.
  (Superseded by [0057](0057-core-checks-are-system-workflows.md): `SYSTEM_PRESETS` holds the 13
  checks.)
- **Hub listeners are code in a registry.** A listener is TypeScript in a static registry
  (`apps/api/src/services/hub/listeners`), not a workflow and not a trigger row. Its `apply` step
  and the "done" marks of its deliveries commit in one transaction. Work that calls Jev, the agent
  or storage runs in `prepare`, before that transaction.
- **Scans are jobs on their own queue.** A `scans` queue in `apps/api` runs one scan per
  connection at a time. A scheduler starts the scans that are due, and Scan now adds one job. The
  import writes `vendor_finding` rows and emits hub events in one transaction.
- **Pentests are jobs on their own queue.** A `pentests` queue in `apps/api` runs one test per
  workspace at a time. Start and Retest add one job. A 5-minute `pentest-tick`, like the scan
  scheduler, fails runs whose lease ended and queues again runs whose job was lost; it reads no
  findings and starts no test. Besides the clock, the scan scheduler and `pentest-tick` are the
  only timers.
- **Each module has one signal adapter.** An adapter reads its own rows and returns control
  signals. A signal is one `control_signal` row per source and SCF control. It has an outcome
  (`pass`, `fail`, `accepted`, `void`), a severity, a fix-by date, optional proof and the evidence
  items that the proof covers. The adapter also holds the module's task rules, clock columns and
  Jev link text. Generic listeners turn signals into evidence proofs, owner tasks, control state,
  risks and trust claims.
- **Signals key on the SCF control id.** A signal names `IAC-02`, not a workspace control row or
  a framework. Every adopted framework that maps that control sees the change at once, and a
  framework adopted later sees signals that already exist.
- **One writer per derived table.** Only the hub writers change these rows: `control_signal`,
  `source_control_link`, the derived `control` and `evidence` columns and hub tasks. They also
  own hub risks, their `risk_control` rows, `trust_claim` and `framework_score_day`. An API
  service that must write these rows calls the writer as a library function. A test checks it,
  as `workflow-draft-columns.test.ts` does for 0042.
- **Workflows are only for the workflow agent and custom automations.** Workflow triggers
  subscribe to the same catalog, so a member can post to Slack or open a Jira issue on
  `task.created` or `control.state_changed`. Steps can use the tools of a vendor connection, such
  as Google Workspace. Compliance sync never ships as a preset.
- **Delivery is exactly once per event and listener; effects are idempotent.** The unique key
  `(event_id, listener)` makes fan-out safe to repeat. Writers upsert on natural keys: proofs on
  `(evidence_id, origin_key)`, tasks on `(workspace_id, producer, subject_ref)`, signals on
  `(workspace_id, source_kind, source_id, scf_control_id)`. Producers that retry set `dedupe_key`.
- **Order holds per listener and subject.** A delivery job takes a Postgres advisory lock on
  `(listener, workspace, subject key)` and handles that key's deliveries oldest first. Nothing is
  ordered across subjects. So writers lock the rows they recompute (`ORDER BY id FOR UPDATE`)
  before they read, and they emit a change only when the locked row changes.
- **A depth cap stops loops.** An event that a listener emits has the depth of its cause plus 1.
  `ctx.emit` drops an event deeper than 10 and logs the chain. The delivery does not fail. The
  longest chain without a repeated event type has depth 6.
- **Retry state is in Postgres.** BullMQ `attempts` stay at 1, as in 0038. A failed delivery
  waits 30 s, doubles to at most 1 h, and fails after 8 attempts with a fixed error code. Failed
  rows stay 30 days. A CLI redrives them. `agent_off` does not count as an attempt: the delivery
  waits until the agent is on.
- **Replay is reconcile.** The hub deletes events after 7 days, so it does not replay old events,
  and a listener never keeps state only in the outbox: what it must remember longer lives in a
  row it writes, such as `policy_drift`. Each listener has a `version` and a
  `reconcile(workspaceId)` that rebuilds its output from current rows. A higher version backfills
  every workspace. Listeners that declare it also reconcile once a day.
- **Time becomes events.** A `clock` job runs every 5 minutes. It emits an event when a fix-by
  date, an evidence expiry, a risk acceptance expiry or a vendor report expiry passes. It also
  emits the end of each workspace day. Listeners never poll.
- **Vendor scan findings are the reference case.** A finding is a signal of its vendor, through
  the vendor module's `vendor_finding` adapter. Its signals use the Jev link, not text rules. An
  open finding opens a task for the owner of the linked control. A full scan that verifies the fix
  writes fix proof for that finding. A high or critical `wont_fix` needs a risk acceptance with an
  expiry, and the acceptance stops the block until it expires.

## What this supersedes

- **0038 "Our own BullMQ is the engine":** `dispatch` and its minute scheduler move from the
  `workflows` queue to the `hub` queue. `schedule-tick`, `run`, `reaper` and `provision` stay.
- **0038 event catalog:** the fixed catalog with ids-only rows becomes a typed catalog. Each
  event has a payload of ids and codes, a `dedupe_key`, a `depth` and an audience (customer,
  internal or retired). The CRM events stay as retired, so stored workflow versions still decode.
- **0038 "System workflows are presets in code":** the mechanism stays, and the list is empty.
  No core check is a preset. Compliance sync is hub listeners, and scans are `scans` jobs.

## Consequences

- Compliance sync and scans run when the agent is off. Vendor report reads use the AI Gateway,
  not the agent. Only the policy drift draft needs the agent: it waits with `agent_off` until the
  agent is on. The drift task opens without it.
- A new module adds its tables, its catalog events and one adapter. The adapter holds its signal
  rules, task rules, clock columns and link text. A module that must read a file or call a model
  first also adds one listener for that step. A module adds no queue and no migration for proofs.
- Workflow runs and hub deliveries come from one claim. A workflow cannot see an event that the
  hub did not claim.
- The hub writes rows, not tasks in a preset. Members cannot edit the hub's rules; they edit
  control owners, statuses, acceptances and automation pauses.
- `emitRefusal` in `workflow-engine.ts` and the hand-kept `CompEventType` union in
  `packages/workflows/src/sdk.ts` read the new catalog, and a test keeps them equal.
- The duplicate Bun Redis connection helper in `workflow-bullmq.ts` and `memory-copy-bullmq.ts`
  moves to one module, which the `hub` and `scans` queues also use.
