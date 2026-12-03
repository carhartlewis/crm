# 0054: The compliance hub

**Status:** proposed (2026-12). Supersedes in part [0038](0038-workflows.md): dispatch leaves the
workflow engine, and the event catalog gets payloads, dedupe keys and a depth. Builds on
[0012](0012-electric-sync-behind-the-api.md), [0016](0016-prefixed-record-ids.md),
[0037](0037-synced-memory-graph.md) and [0042](0042-workflow-editor-reads-synced-drafts-and-runs.md).
The product decision is [0053](0053-comp-ai-compliance-platform.md). Spec:
`.scratch/compliance-hub/spec.md`.

## Context

A compliance platform must keep controls, evidence, tasks, risks and the trust center in step
with every module, for every framework. comp-neo (at `d1ecc95`) connects each module by hand:

- Evidence starts in four ways: bus to task (risk, vendor, cloud), a direct API trigger
  (awareness courses), a flag plus a cron (policies), and a call inside the transaction (pentest,
  departures).
- Each evidence job is wired in about five places: a code list, a job constant, a coverage row,
  a subscriber file and a sweep (`packages/framework-provisioning/src/system-evidence-coverage.ts`).
- The trust center has its own outbox: about 11 database triggers and a 5-minute sweep.

Cloud evidence shows the cost. Jev links a cloud issue to a control (`CloudIssueControl`,
written in `apps/trigger/src/cloud-scans/classification.ts`). Cloud evidence ignores that link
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

The request says that core checks already moved from system workflows to direct jobs. That is
true in comp-neo (`SYSTEM_PRESETS = []`, `packages/workflows/presets/index.ts`). It is not true
here: system workflows still run research, fill and contact sync
(`packages/workflows/src/presets.ts`). Direct jobs for hub listeners are a new decision in this
repo.

## Decision

- **One outbox and one catalog.** `workflow_event` stays the outbox and keeps its name. It gets
  `payload`, `dedupe_key`, `depth` and `cause_event_id`. The catalog moves from
  `@crm/workflows/events` to `@crm/core/events`, with one Effect `Schema` per event type.
  `@crm/workflows/events` re-exports it. A payload holds ids and fixed codes only; listeners read
  current rows by id.
- **Events go in the same transaction as the change.** API writes call `RecordTx.event` or
  `Hub.record(tx, …)`. `recordNow` stays only for writes outside our transactions, such as the
  better-auth member hook.
- **The hub owns dispatch.** A new `Hub` service in `apps/api` replaces `WorkflowEvents`. It owns
  the outbox, `wake()` and a new BullMQ queue, `hub`, and it runs without `AGENT_PROXY_SECRET`.
  In one transaction, dispatch claims a page of events, inserts workflow runs with the existing
  `planEvent`, inserts one `hub_delivery` row per matched listener, and sets `processed_at`.
- **Hub listeners are direct background jobs.** A listener is TypeScript in a static registry
  (`apps/api/src/services/hub/listeners`), not a system workflow and not a trigger row. Its `apply`
  step and the "done" marks of its deliveries commit in one transaction. Work that calls Jev, the
  agent or storage runs in `prepare`, before that transaction.
- **Every module plugs in once, as a signal adapter.** An adapter turns its own rows into
  control signals: one `control_signal` row per source and SCF control, with an outcome (`pass`,
  `fail`, `accepted`, `void`), a severity, a fix-by date and optional proof. Generic listeners
  turn signals into evidence proofs, owner tasks, control state, risks and trust claims.
- **Signals key on the SCF control id.** A signal names `IAC-02`, not a workspace control row or
  a framework. Every adopted framework that maps that control sees the change at once, and a
  framework adopted later sees signals that already exist.
- **One writer per derived table.** Only the hub writers change `control_signal`, the derived
  `control` and `evidence` columns, hub tasks, `trust_claim` and `framework_score_day`. A test
  checks it, as `workflow-draft-columns.test.ts` does for 0042.
- **Workflows stay for the workflow agent and custom automations.** Workflow triggers subscribe
  to the same catalog, so a member can post to Slack or open a Jira issue on `task.created` or
  `control.state_changed`. Compliance sync never ships as a preset.
- **Delivery is exactly once per event and listener; effects are idempotent.** The unique key
  `(event_id, listener)` makes fan-out safe to repeat. Writers upsert on natural keys: proofs on
  `(evidence_id, origin_key)`, tasks on `(workspace_id, producer, subject_ref)`, signals on
  `(workspace_id, source_kind, source_id, scf_control_id)`. Producers that retry set `dedupe_key`.
- **Order holds per listener and subject.** A delivery job takes a Postgres advisory lock on
  `(listener, workspace, subject key)` and handles that key's deliveries oldest first. Nothing is
  ordered across subjects.
- **Retry state is in Postgres.** BullMQ `attempts` stay at 1, as in 0038. A failed delivery
  waits 30 s, doubles to at most 1 h, and fails after 8 attempts with a fixed error code. Failed
  rows stay 30 days. A CLI redrives them.
- **Replay is reconcile.** Events are pruned after 7 days, so the hub does not replay old events.
  Each listener has a `version` and a `reconcile(workspaceId)` that rebuilds its output from
  current rows. A higher version backfills every workspace. Listeners that declare it also
  reconcile once a day.
- **Time becomes events.** A `clock` job every 5 minutes emits events for times that pass: a
  fix-by date, an evidence expiry, a risk acceptance expiry, a vendor report expiry and the end
  of a workspace day. Listeners never poll.
- **Cloud security is the first worked case.** Cloud signals use the Jev link, not text rules.
  An open issue opens a task for the owner of the linked control. A scan that verifies the fix
  writes fix proof for that issue. A high or critical `wont_fix` needs a risk acceptance with an
  expiry, and the acceptance stops the block until it expires.

## What this supersedes

- **0038 "Our own BullMQ is the engine":** `dispatch` and its minute scheduler move from the
  `workflows` queue to the `hub` queue. `schedule-tick`, `run`, `reaper` and `provision` stay.
- **0038 event catalog:** the fixed catalog with ids-only rows becomes a typed catalog with
  payloads of ids and codes, a `dedupe_key`, a `depth` and an audience (customer or internal).
- **0038 "System workflows are presets in code":** this stays for workflows. Compliance sync is
  hub listeners.

## Consequences

- Compliance sync runs when the agent is off. Listeners that need the agent (vendor report reads,
  policy drafts) fail with `agent_off` and retry.
- A new module adds catalog events, one adapter and its rule or Jev links. It adds no listener,
  no queue and no migration for proofs.
- Workflow runs and hub deliveries come from one claim. A workflow cannot see an event that the
  hub did not claim.
- The hub writes rows, not tasks in a preset. Members cannot edit the hub's rules; they edit
  control owners, statuses, acceptances and automation pauses.
- `emitRefusal` in `workflow-engine.ts` and the hand-kept `CrmEventType` union in
  `packages/workflows/src/sdk.ts` read the new catalog, and a test keeps them equal.
- The duplicate Bun Redis connection helper in `workflow-bullmq.ts` and `memory-copy-bullmq.ts`
  moves to one module, which the `hub` queue also uses.
