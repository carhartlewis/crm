# 0057: Core checks are system workflows

**Status:** accepted (2026-12). Supersedes in part [0054](0054-compliance-hub.md): the empty
system preset list, "every core check is a direct background job, never as a system workflow" and
"members cannot edit the hub's rules". Amends [0038](0038-workflows.md): provisioning leaves the
engine, and a run can be driven by the API instead of the engine. Spec:
`.scratch/compliance-hub/spec.md` sections 8 and 10.

## Context

ADR 0054 made every core check a direct BullMQ job and left `SYSTEM_PRESETS` empty. The
Workflows page was then empty, and nothing showed members what Comp AI does by itself. The user
asked for "lots of system ones". Offered read-only listings, starter templates or real system
workflows, they chose real system workflows.

0054 had a reason: in comp-neo, presets drift, and a customized copy stops proving evidence. So the
check itself must not live in editable step code, and it must keep the hub's guarantees: one
delivery per event and listener, a lease, an advisory lock per listener and subject, order per
subject, idempotent writes, 8 attempts with backoff, the depth cap, and `agent_off` waits. It must
also run when the agent is off. The workflow engine exists only with `AGENT_PROXY_SECRET`, and it
runs steps in eve sandboxes, so it cannot be the check's executor.

## Decision

- **Each core check is a system workflow.** There is one preset per hub listener and one for
  vendor scans. Provisioning makes each one in every workspace (`owner_kind = system`). The preset
  key is `check:<id>`:

  | Check id (preset key `check:<id>`) | Name                              | Built-in action        |
  | ---------------------------------- | --------------------------------- | ---------------------- |
  | `people-directory`                 | Add members to People             | `hub:people-directory` |
  | `control-link`                     | Link findings to controls         | `hub:control-link`     |
  | `signals`                          | Collect control signals           | `hub:signals`          |
  | `evidence`                         | Keep evidence up to date          | `hub:evidence`         |
  | `control-state`                    | Keep control state current        | `hub:control-state`    |
  | `tasks`                            | Open and close compliance tasks   | `hub:tasks`            |
  | `risks`                            | Raise risks from failing controls | `hub:risks`            |
  | `vendor-reports`                   | Read vendor security reports      | `hub:vendor-reports`   |
  | `policy-drift`                     | Spot policy drift                 | `hub:policy-drift`     |
  | `policy-draft`                     | Draft policy updates for drift    | `hub:policy-draft`     |
  | `trust-claims`                     | Keep trust center claims current  | `hub:trust-claims`     |
  | `score-history`                    | Record daily framework scores     | `hub:score-history`    |
  | `vendor-scans`                     | Scan connected vendors            | `scans:scan`           |

  A listener added later gets a `CHECKS` entry, or `check-presets.test.ts` fails.
- **What stays internal.** The clock, `repair`, `reconcile`, `daily`, `dispatch`, `scan-tick` and
  `pentest-tick` are not workflows. They only make events, start due work or mend leases.
- **Pentests have no system workflow.** The coordinator's design had a scheduled pentest
  workflow, but pentests have no schedule: a member starts a test or a retest, and
  `pentest-tick` only ends lost runs. Results reach the hub as `pentest.*` events, so they show
  as runs of `signals` and `control-link`.
- **Vendor scans run on each connection's interval, not a workflow schedule.** A scan's due time
  is `connection.next_scan_at` (60 minutes to 30 days, per connection), which a schedule trigger
  cannot hold. `scan-tick` stays the timer. The scan preset has no trigger rows; its built-in step
  says when it starts ("On each connection's scan interval"). Each scan is one run.
- **The built-in step.** A new step kind in `@comp/workflows/definition`:

  ```ts
  export const BUILTIN_ACTION_PATTERN = /^(hub:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|scans:scan)$/;
  export const BuiltinStepConfig = Schema.Struct({
    /** `hub:<listener id>` or `scans:scan`. Runs in the API, never in eve. */
    action: Schema.String.check(Schema.isPattern(BUILTIN_ACTION_PATTERN)),
  });
  // WorkflowNode gains:  builtin: Schema.optionalKey(BuiltinStepConfig)
  // STEP_KINDS gains:    "builtin"
  ```

  The node is `{ key: "check", kind: "builtin", name: <check name>, label: "Built in",
  inputs: [], outputs: [{ name: "summary" }], tools: [], code: null, agent: null, each: null,
  builtin: { action } }`. `definitionProblems` refuses a built-in step with code, agent settings,
  `each`, tools or inputs, a second built-in step, an edge into it from anything but `trigger`, and
  any other edge from `trigger`. So every added step runs after it. A definition with a built-in
  step counts as having a start, and its step needs no code. `optionalKey` keeps stored versions
  decoding.
- **Triggers are the listener's events.** A hub check's triggers are one enabled event trigger per
  event in the listener's `events`. `signals` has 35 and `tasks` 31, so the schema allows
  `MAX_CHECK_TRIGGERS = 64`, and `definitionProblems` keeps `MAX_TRIGGERS = 20` for a definition
  without a built-in step. The trigger rows are for display and for the run's `trigger_id`.
  Routing still comes from the listener registry, so a workspace whose check is not made yet
  still gets every delivery.
- **The preset list lives in the API.** Hub triggers come from `ADAPTERS` through the listener
  registry, which `@comp/workflows` cannot import. `packages/workflows/src/checks.ts` (client-safe)
  holds `CHECKS`: per check id, `name`, `description`, `pauseWarning` and a text `revision`.
  `apps/api/src/services/hub/check-presets.ts` builds `CHECK_PRESETS` from `CHECKS` and
  `LISTENER_SPECS` (`{ id, version, events }` of all 12 listeners, exported by
  `listeners/index.ts` without deps; a test keeps it equal to `hubListeners(deps)`).
  `apps/api/src/services/system-presets.ts` exports `SYSTEM_PRESETS = CHECK_PRESETS` and
  `presetByKey` (system, then retired). `@comp/workflows/presets` keeps the plan functions and
  `RETIRED_PRESETS`, and loses its `SYSTEM_PRESETS` and `presetByKey`.
- **The preset version follows the listener.** `version = listener.version + CHECKS[id].revision`
  (the scan preset uses its revision alone). Raising either raises the preset. A change to the
  name or text raises `revision` and does not reconcile every workspace. `check-presets.test.ts`
  keeps each preset's version and trigger list in a fixture, so new triggers without a new version
  fail. `concurrency` is 5: it limits only the added steps, which the engine runs.
- **The hub executes `hub:` steps; the engine never does.** A run has a new column,
  `workflow_run.driver` (`engine`, `hub` or `scans`, default `engine`). Only the driver changes a
  run. Every engine store query (`claimRun`, `liveRuns`, `idleWaits`, `stalledSteps`,
  `expiredLeases`) reads only `driver = 'engine'`. `planEvent` skips a definition with a built-in
  step, and the listening-trigger query leaves out `check:` workflows.
- **One run per delivery.** `hub_delivery` gets `run_id` (plain text, nullable). The run lives
  with its delivery row, in the same transactions:

  | Hub moment (8.1)                          | `hub_delivery`                   | `workflow_run` (driver `hub`)                                                             | built-in `workflow_step_run`               |
  | ----------------------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------ |
  | dispatch claim                            | inserted `pending` (or `paused`) | inserted `queued` by `planCheckRun`, ON CONFLICT `(event_id, trigger_id)`                 | `pending`; added steps `pending`           |
  | deliver claim                             | `running`, attempt + 1           | `running`, `started_at` on the first claim                                                | `running`, `attempt`                       |
  | apply commits                             | `done`                           | no added steps: `succeeded`. Added steps: `queued`, `driver = 'engine'`, then a `run` job | `succeeded`, `output` = summary            |
  | failure, retry left                       | `pending`, backoff               | `waiting`, `error` = code and message                                                     | `waiting`, `resume_at` = `next_attempt_at` |
  | `agent_off`                               | `pending`, no attempt            | `waiting`, "Waits for the agent"                                                          | `waiting`                                  |
  | behind a failed row                       | `pending`                        | `queued`, "Waits for an earlier delivery"                                                 | `pending`                                  |
  | 8 attempts, `invalid`, `unknown_listener` | `failed`                         | `failed`                                                                                  | `failed`, `error`                          |

  `planCheckRun(event, check, newId)` lives in `workflow-plan.ts`. It sets `trigger_type =
  'event'`, the check's trigger row for the event type, `input = eventPayload(event)`, the subject,
  `acts_as = version.published_by ?? event.actor_user_id` and one step row per node. A batch of n
  rows updates n runs. Each one's summary is the batch's, with `batch: n`.
- **The summary is small.** `CheckSummary = { batch: number; written: Partial<Record<TallyKey,
  number>>; emitted: number }` in `@comp/workflows/checks`. `ApplyCtx` gets `tally(key, n)`, and the
  writers count through it (`hubWriters(tx, tally)`). `TallyKey` is `people`, `links`, `signals`,
  `proofs_added`, `proofs_revoked`, `control_states`, `tasks_opened`, `tasks_closed`, `risks`,
  `claims`, `scores`, `documents`, `drifts` or `sessions`. The summary goes in the step's `output`,
  which syncs only in the one-run shape. No code, input or log is in a shape.
- **Scans drive their own runs.** `Scans.start` inserts the run (driver `scans`, trigger `schedule`
  from the tick, `manual` with `started_by` for Scan now and a new connection, `request_key =
  scan:<scanId>`) in the transaction that inserts the `vendor_scan` row. The import finishes it in
  its own transaction, with `ScanSummary = { scanId, vendorId, connectionId, coverage, found,
  reopened, fixed }` as the step's output. A failed scan fails the run with the scan's code.
- **Added steps run in the engine.** At hand-off the run is `queued` with driver `engine`. The hub
  adds a `run` job when the engine is on; otherwise the reaper queues it later. Added steps read
  `inputs.summary` from the built-in step and `inputs.event` from the run. They take the
  workflow's slots and act as the version's publisher, as in 0038. A preview stubs the built-in
  step as "would do" and runs the added steps. A manual run of a check is refused
  (`not_runnable`).
- **Suspension stops only the added steps.** Hub runs never count toward
  `consecutive_failures`. While a check is suspended (failing added steps, or the publisher left),
  the hub still runs the built-in step and ends each run there, with the added steps `skipped`
  and `skipped_reason = 'suspended'`.
- **Pause lives in `workflow.status`.** Pausing a check sets its workflow to `paused`, as for any
  workflow. In the same transaction, the workspace's `pending` deliveries of that listener become
  `paused` (a new `hub_delivery` status, index `(workspace_id, listener) WHERE status = 'paused'`).
  Dispatch inserts `paused` rows while the check is paused. `claimDeliveries` reads the check's
  status under the key's advisory lock, turns a paused key's pending rows to `paused` and answers
  `idle`, so a race with pause never runs a row. Dispatch and `claimDeliveries` read the check's
  workflow row `FOR SHARE`, which waits for an open pause or resume, so a resume that commits
  during a dispatch or a claim never leaves its rows `paused`; `repair` also moves `paused` rows of
  a check that is no longer paused back to `pending`. Running rows finish. `repair` and `daily`
  skip reconciles of a paused check. Prune keeps the events of paused rows. Nothing fails while
  paused.
- **Resume reconciles.** Resume sets the workflow `active` and the paused rows `pending`, due now,
  attempts unchanged, in one transaction. After the commit `Hub.resumed(workspaceId, checkId)`
  queues a `deliver` job per key and a `reconcile` job tagged `resume.<epoch ms>`. Paused rows run
  in order, because listeners without `reconcile` (`control-link`, `vendor-reports`,
  `policy-draft`, `score-history`) would lose work otherwise. Pausing `vendor-scans` stops
  scheduled scans (`scan-tick` skips that workspace's connections) and makes Scan now answer
  `paused`. Its resume needs nothing more: due connections scan at the next tick.
- **Provisioning moves to the hub.** The engine's `materializeIn`, `updateTo`,
  `provisionWorkspace` and `provisionAll` move to `apps/api/src/services/workflow-provision.ts`
  (`makeProvisioning`). The `provision` job moves from the `workflows` queue to the `hub` queue
  (job id `provision.<workspaceId>`). `Auth.ts` calls `Hub.provision`, and `Hub` runs
  `provisionAll` at startup. So checks exist without the agent. Every start makes each check in
  the workspaces that lack it (one query per preset), so a workspace whose `provision` job was
  lost gets its checks at the next start; the KV mark gates only the update pass.
- **The locked parts follow the preset, even when customized.** For a `check:` preset,
  provisioning moves every copy that is not archived. `mergeLocked(definition, preset)` (in
  `@comp/workflows/presets`) takes the preset's built-in step, its trigger edge, its triggers and
  `manual: null`, and keeps the added steps and their edges. It writes a new version (`source =
  'preset'`, `published_by` kept from the active version) and the same merge on the draft.
  `customized_at` stays. The name and description are the preset's too, since nobody can rename
  a check.
- **Permissions.** `lockedProblems(definition, preset)` in `@comp/workflows/presets` finds any
  change to the locked parts. `Workflows.ts` refuses it on every draft write, publish and status
  change, and refuses a built-in step in any workflow that is not a check. The `workflows` agent's
  tools answer `locked` or `forbidden` with the same words.

  | Action on a check                                                               | Member | Owner or admin |
  | ------------------------------------------------------------------------------- | ------ | -------------- |
  | See the workflow, its runs and run details                                      | yes    | yes            |
  | Add, edit or remove steps after the built-in step; preview; publish             | no     | yes            |
  | Pause (the UI shows `pauseWarning`: evidence stops) and resume                  | no     | yes            |
  | Reset to default (removes the added steps)                                      | no     | yes            |
  | Edit, move or delete the built-in step; change triggers or manual input; rename | no     | no             |
  | Start a manual run; archive                                                     | no     | no             |

- **Retention.** Succeeded `hub` runs go with their done deliveries after 7 days (the hub's
  `prune`). Other runs keep the engine's 30 days.

## What this supersedes

- **0054 "The system preset list is empty":** `SYSTEM_PRESETS` is the 13 checks. `RETIRED_PRESETS`
  and their archiving stay.
- **0054 "Every core check is a direct background job":** the work still runs as hub `deliver`
  jobs and `scans` jobs in `apps/api`, with the same guarantees. Each delivery and each scan is
  also a run of a system workflow, and that workflow can be paused.
- **0054 "Workflows are only for the workflow agent and custom automations":** they also hold
  the core checks. Compliance logic still never ships as step code.
- **0054 consequence "Members cannot edit the hub's rules":** still true for the built-in step.
  Owners and admins can now pause a check and add steps after it.
- **0038 "System workflows are presets in code":** check presets are built in `apps/api`, and
  provisioning runs in the hub. A customized check still takes the locked parts of each new
  preset version.

## Consequences

- The Workflows page shows 13 system workflows, each with live runs, from the first workspace on.
  So the list drops its blank state, its archived toggle (`?archived=1`) and its archived rows:
  a list that always holds the checks needs no empty state, and archived workflows (never a
  check) open only from a link, such as a record's runs. A loaded list with no rows says the
  checks are being set up.
- `workflow_run` and `workflow_step_run` grow by about one run and one or more step rows per
  delivery. A first scan of a large account writes thousands. The 7-day retention for succeeded
  hub runs bounds the workspace shapes; measure them before phase 5.
- A paused check stops evidence, tasks or claims for that workspace until resume. Its events stay
  until then. The UI warns before pausing.
- Every hub transaction also writes run rows, so the hub writes about twice as many rows.
- Two executors share one run table. The `driver` column is the boundary; a test checks that every
  engine store query filters on it.
- Migration (build): `workflow_run.driver text NOT NULL DEFAULT 'engine'`, `hub_delivery.run_id
  text NULL`, the `hub_delivery_paused` index, and the engine's live-run index rebuilt with
  `driver = 'engine'` in its predicate. Apply it to `comp` and `comp_workflows_engine_test`.
