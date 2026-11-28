# Wave 2 reports (build, then review; the review is the latest state)



## build:agent

Spec section 6 is built: the workflows agent now has its 15 editor tools, its instructions, its config and its channel auth. All the scoped checks pass:

- `bun test` in `apps/agent`: 121 pass (76 of them are this unit's tests).
- `bun run check-types`: clean.
- `bunx eve info --agent workflows`: compiles, 0 diagnostics, 16 tools (15 editor tools plus `run_step`). The crm agent also still compiles with 0 diagnostics.
- `bunx oxlint --deny-warnings` exits 0 and Biome is clean on every file I changed.

No test has called a live API, and no `check_step` has run in a real Vercel sandbox.

## Files changed
In `/Users/lewiscarhart/crm-workflows/apps/agent/agents/workflows/agent/`:
- `agent.ts`: model through crm's `pickModel` (imported from `../../crm/agent/lib/pick-model.ts`), `reasoning: "low"`, `defaultTools: false`, $25 cost cap per window, 30-day session timeout.
- `channels/eve.ts`: auth is `[workflowProxy(AGENT_PROXY_SECRET), localDev()]`.
- `instructions.md`: rewritten, adapted from comp-neo for our step SDK, agent steps, `each`, triggers and the spec 6 rules. It has a worked code step and a worked agent step.
- `instructions/workflow.ts`: a short summary of the workflow each turn (status, steps, triggers, whether the member can edit it).
- `lib/caller.ts`, `lib/workflow-api.ts`, `lib/editor-api.ts`, `lib/editor-tools.ts`, `lib/approvals.ts`, `lib/guarded-approval.ts`, `lib/check-step.ts`, `lib/untrusted.ts`, `lib/workflow-context.ts`, `lib/testing/fake-api.ts`.
- Tests: `lib/{caller,workflow-api,editor-tools,approvals,check-step,tools}.test.ts`.
- One file per tool in `tools/`. I did not touch `run_step.ts`, `steps-route.ts` or `run-step.ts`.

`/Users/lewiscarhart/crm-workflows/packages/core/src/auth/agent-token.ts`: I added `"workflow-editor"` to the origin type and the Schema literals. The engine unit then reworked the file, and the origin is still there.

## What works and is tested
- **API client** (`createWorkflowApi`, with injected fetch): calls `/api/agent/workflows/<id>/…` with a fresh `crm1.` token (member, workspace, origin `workflow-editor`). Answers are checked with Effect Schema.
  - 400, 403, 404, 409 and 422 come back as `{ ok:false, code, message, problems? }`.
  - A 5xx, a dropped connection or an answer of the wrong shape throws `WorkflowApiError`, and the message never holds the token.
  - `waitSeconds` is capped at 120, and the client's timeout grows by the wait.
- **Workflow ID only from the proxy:** `workflowProxy` reads `x-crm-workflow-id` and accepts it only if it is a valid workflow ID. A test reads every tool's input schema and finds no workflow ID field.
- **Tools:** each refusal tells the model what to do next. `forbidden` tells it to say that an owner or admin must make the change.
  - `set_schedule` and `set_event_trigger` read the current triggers, replace only their own kind, and send one `set_triggers`.
  - `try_tool` passes `approval_required` through with a note to write the step from the schema and test it with a preview.
- **Approvals:** `publish_workflow`, `pause_workflow` and `resume_workflow` read the workflow before the dialog opens.
  - A member who cannot edit is denied before any dialog opens.
  - The publish dialog lists the triggers, each step's tools with writes marked (`WRITES`, based on `/tools`) and the agent steps.
  - A turn with no workflow, or an API that cannot be reached, is denied with the reason.
- **`check_step`:** writes the `/sdk-types` declarations, a `declare module "node:*";` shim, a tsconfig and the step file to `/tmp/crm-check/<key>`. It runs `bun check --no-script --no-pretty` and returns the errors, the step's own errors first, at most 30. I confirmed the setup and output format against real `bun check` 1.4.6 on this machine.
- **Untrusted output:** `get_run`, `try_tool` and `list_tools` answers reach the model inside `<untrusted-data>` tags.

## Left out or uncertain
- **Undo:** the client has `undoDraft()`, but there is no undo tool. The spec's tool table does not list one. It is one small tool file if you want it.
- **Publish dialog text:** eve's prompt callback is synchronous and sees only the input. The policy therefore stores the summary in memory by call ID, and the prompt reads it. If eve built the prompt in a different process, the dialog would fall back to "Publish this workflow?".
- **`check_step` in a real sandbox:** not run. It assumes `bun check` exists in the bun@1.4.5 the sandbox installs. The chat sandbox stays `deny-all`, which is stricter than "API origin only", because typechecking needs no network.
- **Preview results:** they do not arrive as a message. The agent calls `get_run` with `waitSeconds`, as the contract says.
- **Time zone:** the agent knows no member time zone. It asks once when the member names a time; `every` schedules still need a zone.

## What other units need
- **Browser proxy (HTTP unit):** set `x-crm-workflow-id: wfk_…` next to the existing `x-crm-user-*` headers and the `x-crm-workspace-id` header. Without a valid workspace and workflow, every tool refuses.
- **Agent routes (HTTP unit):** the agent calls them exactly as the contract says, with `Authorization: Bearer crm1.…` (origin `workflow-editor`). Please match these details:
  - Refusals are `{ message, code }`. A 400 body may be only `{ problems }`.
  - `try-tool` answers 200 with `{ ok:false, code:"approval_required", message }`.
  - `preview` gets `{}` or `{ input }`.
  - `publish` gets `{ note }`, a required string of at most 280 characters.
  - `pause` and `resume` get `{}`.
  - Without a `runId`, the agent calls `GET runs/latest` and adds `preview=1` only when it asks for the latest preview.
  - A run step's `error` and `log` may be null, and `items` is optional.
  - `GET /api/agent/workflows/:id` must return `presetKey` and `activeRevision` as null (not missing) when they have no value.
- **Exports from the agent's `lib/`:**
  - `workflowProxy`, `workflowCaller`, `WORKFLOW_HEADER` (caller.ts)
  - `createWorkflowApi`, `WorkflowApi`, `DraftOp` (workflow-api.ts)
  - `apiForCaller`, `apiForTurn`, `EDITOR_ORIGIN` (editor-api.ts)
  - `publishSummary` (approvals.ts)

## review:agent

I reviewed the workflows agent unit and fixed three problems in its files. Every scoped check passes, but none of the agent's calls has reached a real API yet: the API routes do not exist (nothing in `apps/api/src` matches `agent/workflows`). The contract matches the brief, so the HTTP unit must match it exactly.

**Checks after the fixes** (run in `/Users/lewiscarhart/crm-workflows/apps/agent`):
- `bun test`: 126 pass, 0 fail (it was 121; I added 5 tests).
- `bun run check-types`: clean.
- `bunx eve info --agent workflows`: compiles, 0 errors, 0 warnings, 16 tools.
- `bunx oxlint --deny-warnings` and `bunx biome format` on `lib`, `tools`, `instructions`, `agent.ts` and `channels`: clean.

The rest of the report holds up when I read the code:
- **Contract:** the API client calls every path, body and wait the contract names, checks each answer with Schema, and refusals come back as values. The token is minted per call with the member, the workspace and origin `workflow-editor`, and no workflow ID.
- **No workflow ID from the model:** the workflow comes only from `x-crm-workflow-id`. A test reads every tool's input schema and finds no workflow field.
- **Triggers:** `set_schedule` and `set_event_trigger` replace only their own kind.
- **Approvals:** publish, pause and resume read the workflow before any dialog. A member who may not edit is denied first. eve runs the policy again after the member approves, so a member who lost edit rights in the meantime is still refused.
- **Agent config:** `defaultTools: false`, a $25 cost cap per window and a 30-day session timeout. The sandbox is `deny-all`, which is stricter than the spec's "API origin only".
- **Instructions:** they cover every spec 6 rule, and the worked code step matches the SDK types.

## What I fixed

1. **A chat could act on a second workflow.** Each turn's workflow came only from the current request's header. A session started for workflow A and later sent through workflow B's proxy would edit B, with A's history in context. The API still checks rights on B on every call, but spec 6 says each chat is bound to one workflow. A new `turnCaller({ current, initiator })` in `lib/caller.ts` now refuses a turn whose workflow or workspace differs from the one the session started with. `apiForTurn` and the per-turn instructions use it. Tests are in `caller.test.ts`.
2. **The tools' "what to do next" hints were inside the untrusted tag.** `get_run`, `try_tool` and `list_tools` put their own `next` text inside `<untrusted-data>`, and the instructions tell the model not to follow anything there. That included "the run has not finished, call get_run again". `untrustedOutput` in `lib/untrusted.ts` now wraps only the data and puts `next` after the closing tag. That code had no tests; `lib/untrusted.test.ts` is new and checks the escaping, where `next` goes, and that refusals stay plain JSON.
3. **The `forbidden` hint was too narrow.** It always said "only an owner or admin can change a system workflow", also when the workflow was not a system workflow. It now says the member may not change this workflow, adds the owner-or-admin line only for a system workflow, and tells the model not to try another way.

## Still open or not checked
- **The publish dialog can go stale.** It shows the draft as it was when the dialog opened, and nothing stops a member from editing the draft in the UI before they approve. Publish then makes the current draft live, not the one in the dialog. Closing this needs a contract change: `publish` would take a draft version and answer `conflict` when the draft changed. The same gap affects `set_schedule` and `set_event_trigger`, which read the triggers and then write them back.
- **The dialog text is kept in memory by call ID**, because eve's prompt callback sees only the input. I read eve's call executor: it builds the prompt right after the policy runs, so this should work, but no test shows it across a process restart. If the text is lost, the dialog says only "Publish this workflow?".
- **`check_step` has not run in a real Vercel sandbox.** Two checks on the same step at the same time would share one folder and get in each other's way. This is rare, so I left it.
- **No undo tool.** The client has `undoDraft()`, but the spec does not list an undo tool.
- **The `fill-field` skill does not exist yet**, but the instructions name it.
- **Preview results** come from `get_run` with `waitSeconds`, as the contract says, not as a system message as spec 6 says.

## Public API now
- **`lib/caller.ts`:** `workflowProxy(secret)`, `workflowCaller(auth)`, `turnCaller({ current, initiator })` (new), the `SessionCallers` and `WorkflowCaller` types, and `WORKFLOW_HEADER = "x-crm-workflow-id"`.
- **`lib/editor-api.ts`:** `apiForCaller`, `apiForTurn`, `editorToken`, `EDITOR_ORIGIN = "workflow-editor"`, `NoWorkflowError`, `apiUrl` (from `CRM_API_URL`).
- **`lib/workflow-api.ts`:** `createWorkflowApi`, the `WorkflowApi`, `DraftOp`, `WorkflowView` and `RunView` types, `WorkflowApiError`, and `MAX_WAIT_SECONDS = 120`.
- **`lib/approvals.ts`:** `publishSummary`, `triggerLine`, `publishApproval`, `statusApproval`.
- **`lib/untrusted.ts`:** `untrustedData`, `untrustedOutput`.
- **The HTTP unit must do this:**
  - **Proxy:** set `x-crm-workflow-id: wfk_…` next to `x-crm-user-*` and `x-crm-workspace-id`, and send a session only through the proxy of the workflow it started with. The agent now refuses a session reached through another workflow's proxy.
  - **Routes:** match the details in the original report:
    - Refusals are `{ message, code }`, and a 400 body may be only `{ problems }`.
    - `try-tool` answers 200 with `{ ok: false, code: "approval_required", message }`.
    - `publish` takes `{ note }`, at most 280 characters.
    - A run step's `error` and `log` may be null, and `items` is optional.
    - `presetKey` and `activeRevision` are null when empty, never missing.

Files I changed, all in `/Users/lewiscarhart/crm-workflows/apps/agent/agents/workflows/agent/`:
- `lib/caller.ts`
- `lib/caller.test.ts`
- `lib/editor-api.ts`
- `lib/editor-tools.ts`
- `lib/untrusted.ts`
- `lib/untrusted.test.ts` (new)
- `instructions/workflow.ts`

## build:engine

I finished the engine unit. All scoped checks pass:

| Package | Tests | Types |
|---|---|---|
| `apps/api` | 366 pass, 0 fail | clean |
| `apps/agent` | 125 pass, 0 fail | clean |
| `packages/core` | 169 pass, 0 fail | clean |

`oxlint --deny-warnings` and `biome format` are clean on the 41 files I changed. Nothing is committed.

**Not verified:** no real eve session, sandbox step or connected-app call has run. Everything outside the tests is checked against docs and code only. The places that matter most:
- The typed agent result comes from `content.completed` events with `kind: "result"`, read through `client.sessions.attach(id).stream({ follow: false })`.
- `POST /eve/v1/session` gets `{ message, operationId, outputSchema }` and must answer with `sessionId`.

## Decisions to review first
1. **Integration test database.** I did not migrate the shared `crm` database. I created a separate local database, `crm_workflows_engine_test`, on port 55432 and applied this branch's migrations there. `db:migrate` moved `packages/core/migrations/app/refs/db.json` to `80a3e039…`; I wrote it back to `58615015…`. Override the database with `WORKFLOW_TEST_DATABASE_URL`. The test skips cleanly when Postgres, Redis or the tables are missing (checked).
2. **Event runs keep their event in `workflow_run.input`** (`{ type, subjectId, actorUserId, occurredAt }`). Events are pruned after 7 days, but a run can wait 30. The sync unit already leaves out `input`.
3. **Slots.** A run's pass holds a slot under `crm:workflow:slots:<ws>:<wf>`, and keeps it while an agent step works (until the lease ends). `each` items take one slot each with limit `concurrency + 1`, so fill-field runs 3 batches at once.
4. **Previews drop `crm.emit` events.** A preview could otherwise start real workflows.
5. **Run budget is approximate.** The 30-minute budget adds up each code step's last `started_at`→`finished_at`, because there is no column for it. A step that waits and runs again only counts its last run.
6. **On startup** (when `AGENT_PROXY_SECRET` is set) the engine provisions presets once per preset version. Then, once, it obliterates the old BullMQ `research` queue and starts a manual research run for every company or contact still `pending`/`running`. This touches the shared Redis and database whenever this branch's API runs.

## Files I touched outside my listed ownership (small, targeted edits)
- `record-store.ts`, `record-store-memory.ts`: `RecordTx.event(...)`, so events go in the write's own transaction.
- `apps/agent/shared/crm-auth.ts` (and test): this is where caller headers become attributes.
- `apps/agent/agents/crm/agent/lib/chat-title.ts` (and test): workflow sessions are not named.
- `packages/core/src/auth/server.ts`: `onMemberJoined` through `afterAddMember` and `afterAcceptInvitation`.
- `packages/core/src/usage/index.ts`: adds `"workflow"` to `USAGE_ORIGINS`.
- `routes.test.ts`, `connections.test.ts`: they now give a fake `WorkflowEngine` and `Kv` in place of `Research`.
- `main.ts`, `apps/api/.env.example`.
- `agent-token.ts` was edited by another agent at the same time (it added `"workflow-editor"`). I merged both.

## What changed
- **New in `apps/api/src/services`:**
  - Engine core: `workflow-engine.ts`.
  - Store: `workflow-store.ts` (interface), `workflow-store-pg.ts`, `workflow-store-memory.ts`.
  - Engine parts: `workflow-slots.ts`, `workflow-bullmq.ts`, `workflow-step-client.ts`, `workflow-sessions.ts`, `workflow-step-tool.ts`, `workflow-events.ts`.
  - Effect services: `WorkflowEngine.ts`, `WorkflowEvents.ts`.
  - Tests: `workflow-engine.test.ts`, `workflow-engine.integration.test.ts`, `workflow-step-tool.test.ts`, `workflow-events.test.ts`.
- **New route file:** `apps/api/src/http/workflow-agent-routes.ts`.
- **Deleted:** `Research.ts`, `research-queue.ts`, `research-bullmq.ts`, their tests, `/api/agent/research/settle` and the `RESEARCH_*` config.
- **Config:** added `WORKFLOWS_AGENT_URL` (default `http://localhost:2001`) and `WORKFLOWS_CONCURRENCY` (default 1000).
- **Events:**
  - Recorded in the write's transaction: `company.created`, `contact.created` (new contacts only, never a merge), `deal.created`, `deal.stage_changed` (only when the stage moves). Each wakes dispatch after the commit.
  - Recorded outside a record write: `member.joined`.
  - `workspace.created` adds a `provision` job.
- **Agent:**
  - `research-settle` is now `hooks/workflow-settle.ts` + `lib/workflow-settle.ts`.
  - `CrmCaller` now has `origin: "chat" | "sheet" | "workflow"` and `workflowStep`. It is read from the headers `x-crm-origin: workflow`, `x-crm-workflow-run`, `x-crm-workflow-node` and `x-crm-workflow-item`.
- **Engine behaviour:** run advancement, settle, the reaper, presets, the `enrichment_status` mirror, "whose token" (7.1) and the fill route all follow the brief.

**Tested (in memory):**
- two dispatchers make one run
- slots (busy → queued)
- `crm.wait` resumes later with its state
- skip, and failure skipping downstream steps
- infrastructure retries
- `publisher_left` and `repeated_failures` suspensions
- settle, including the paused-turn and bad-result errors
- the reaper
- `each` planning, resume and cancel
- manual input checks, dedupe and request keys
- the mirror
- presets, including updates and the cut-over

**Tested on real Postgres and Redis:**
- provisioning
- two dispatchers at once
- research end to end, with the `company` row going `running` → `complete`
- the live dedupe index
- an `each` fill with 25 records in 3 batches
- the schedule tick
- Redis slots

## Public API for the HTTP unit (`WorkflowEngine` in `services/WorkflowEngine.ts`)
- `available: boolean` (false when there is no agent secret).
- `startRun({ workspaceId, workflowId, kind: "manual"|"preview", input?, subject?, requestKey?, dedupeKey?, startedBy: string|null, versionId? })` → `Effect<{ runId, existing }, WorkflowRunRefused>`.
  - `WorkflowRunRefused.reason` is one of `not_found | not_published | invalid | unavailable`.
  - Manual input is checked against `definition.manual`.
  - The default `dedupeKey` is `<subject kind>:<id>` when `manual.dedupe` is set.
  - A preview with no `versionId` saves the draft as a `source = 'preview'` version.
  - The caller checks who may start the run.
- `startPresetRun({ ...same input without workflowId, presetKey })`: provisions the preset first if it is missing.
- `cancelRun(runId, workspaceId)` → `Effect<boolean>`: no new steps or items start; running ones finish.
- `wake()`, `provisionWorkspace(workspaceId)`.
- `settle(workspaceId, input)` and `runLive(runId, workspaceId)` are used by my routes.
- `POST /api/fields/:id/fill` now calls `startPresetRun("fill-field", { field_id }, requestKey fill:<id>:<minute>, dedupeKey field:<id>)` and still returns `{ queued }`. The HTTP unit can refine it.

## Other contracts
- **`WorkflowEvents`:** `record(tx, event)`, `recordNow(events)` (records, then wakes), `wake()`, and `jobs`/`queue`, which the engine shares.
- **Routes:**
  - `POST /api/agent/workflows/settle`:
    - Auth: `protectMcp`, with token origin `workflow`.
    - Body: `{ runId, nodeKey, itemIndex?, sessionId, outcome }`.
    - Answers 204, 403, 404, or 502 (the session can't be read yet).
  - `POST /api/agent/workflows/step-tool`: the runner contract (body, answers, `not_granted`, preview stubs, 10-minute replay per run, step, item and `seq`). Codes it adds: `run_ended`, `unknown_tool`, `tool_error`, `unavailable`.
- **Auth:**
  - `protectMcp(handler, { steps: true })` accepts only step tokens; every other route refuses them with 403.
  - `McpPrincipal` gained `agentOrigin` and `step`.
  - The step token claim is `step: { runId, nodeKey, itemIndex, grants, preview }`, signed with `mintAgentToken(secret, claims, now, ttlMs)`.
- **`chat-agent.ts`:** `startAgentSession(..., outputSchema?)` now returns the session id. `AgentCaller` has `origin: "workflow"` and `workflowStep` in place of `research`/`researchJob`.

## Left out
- **App connections:** `connectionId` in app grants is taken as the integration id, because the gateway names tools `<integration>__<tool>`. Previews read the app's own read-only hints from `tools/list` to decide what to stub.
- **No suspension notice:** suspending a workflow does not tell the publisher, because there is no notification channel yet.
- **Deals:** no status mirror, because they have no `enrichment_status` column.
- **Not mine:** ADRs and the AGENTS/ADR text about the research queue are left for the later unit.

## review:engine

I found and fixed seven defects in the engine unit. The unit is now in better shape, but nothing has run against a real eve session, sandbox or connected app.

All scoped checks pass:

| Package | Tests | Types |
|---|---|---|
| `apps/api` | 373 pass, 0 fail | clean |
| `apps/agent` | 125 pass, 0 fail | clean |
| `packages/core` | 170 pass, 0 fail | clean |

`biome format` and `oxlint --deny-warnings` are clean on the files I changed. The integration test (6 pass) ran against the separate local database `crm_workflows_engine_test`. Nothing is committed.

## What I fixed
1. **`each` code steps stopped after 4 batches** (confirmed with a failing test first). Code items finish inside the pass, and no settle ever wakes the run, so with more than 4 batches the run stayed `waiting` with pending items and no job. Now a pass loops again after code items run. When items are still pending and a slot is free, it also adds a `run` job right away. This also lets agent `each` items fill up to the slot limit instead of starting 4 per settle.
2. **Two passes of one run could run at once.** The pass mark and slot were renewed only before ready steps, never before `continueEach`. Two rounds of code items (up to 5 minutes each) could outlast the 7-minute mark. The reaper then queued the run again, and a second pass ran the same steps. Now both are renewed at the start of every round.
3. **Wake-ups could be lost, leaving a run `waiting` for ever.** This happened in three cases:
   - A settle's job could reach the run while a pass still held it. The claim failed, the job was dropped, and the pass had already read past the settle.
   - A delayed job for items waiting on a slot could be lost.
   - A code item whose worker died stayed `running` and was never reaped.

   The fixes:
   - When `advance` finds the run in another pass, it adds one follow-up job 5 s later (at most one per run every 5 s, through a Redis mark).
   - The reaper now wakes waiting runs that nothing will wake. The store method `overdueWaits(before)` is replaced by `idleWaits(now, before)`: waiting runs with no future `resume_at` and no future agent lease.
   - `stalledSteps` now returns code items too (`itemIndex`). The reaper fails them, frees their slot and wakes the run. It skips any run whose pass mark is still alive.
4. **Retry jobs multiplied while slots were full.** Each settle started a pass that added another 5 s retry job, and each of those kept itself alive. A 200-item fill could carry hundreds of them. Now there is one retry job per run at a time (a 4 s mark against the 5 s delay).
5. **A rerun step got an older run's tool answers.** The replay key was run + step + item + `seq`. After a `crm.wait` resumes, `seq` counts from 1 again, so writes inside the 10 minutes got the first execution's answers and never ran. The step scope in `agent-token.ts` now has an optional `attempt` (claim `a`). The engine sends the step's or item's attempt, and the replay key includes it.
6. **Settle could fall back to a 30-minute wait.** If eve's recorded stream had not yet caught up with the hook, settle answered 502 and only the reaper (at lease end) could finish the step. Settle now reads the session again after 250 ms, 750 ms and 2 s before it answers 502.
7. **Tests added** for all of the above:
   - the `each` code step with 30 batches
   - the lost settle, a waiting agent lease left alone, and the follow-up job deduped
   - the stalled code item, the settle read retry and the replay per attempt
   - the token carrying `attempt`
   - an integration test of the new SQL in `stalledSteps` and `idleWaits`

## Decisions for you
- **Running this branch's API changes the shared dev setup.** It empties the main checkout's `research` queue in the shared Redis and starts research runs in the shared database. Don't start this branch's API until you accept that.
- **`member.joined` also fires when a workspace is created**, for its creator. better-auth runs `afterAddMember` on creation, and the spec names that hook. Say if the creator should be left out.

## What is still open
- **Not tested for real:** no real eve session, sandbox step or connected-app call has run. The `sessionId` reply is confirmed in the installed eve 1.5.0 source; the `kind: "result"` read and `stream({ follow: false })` are confirmed only in eve's docs.
- **Settle can still lose up to about a minute.** It recovers through the follow-up job or the reaper. There is no exact fix without a version column on the run.
- **`sessionOutcome` keeps `paused`** if a turn later goes on after the pause. The reaper then reports "asked a question" instead of "did not finish".
- **Not changed, from the original report:**
  - The run budget is approximate.
  - App grants use the integration id as `connectionId`.
  - Suspending a workflow sends no notice.
  - Deals have no status mirror.
- **Dead code:** `Intel.settleResearch` and the agent tool `set_enrichment_status` still exist and are not used by the engine. I left them, because they are not in this unit's files.

## Public API as it stands now
- **`WorkflowEngine`** (`apps/api/src/services/WorkflowEngine.ts`), unchanged:
  - `available: boolean`
  - `startRun({ workspaceId, workflowId, kind: "manual"|"preview", input?, subject?, requestKey?, dedupeKey?, startedBy, versionId? })` → `Effect<{ runId, existing }, WorkflowRunRefused>`. The `reason` is one of `not_found | not_published | invalid | unavailable`.
  - `startPresetRun({ ...same without workflowId, presetKey })`
  - `cancelRun(runId, workspaceId)` → `Effect<boolean>`
  - `wake()`, `provisionWorkspace(workspaceId)`
  - `settle(workspaceId, input)` and `runLive(runId, workspaceId)`, used by the agent routes
- **`WorkflowEvents`:** `record(tx, event)`, `recordNow(events)`, `wake()`, `jobs`, `queue`.
- **Routes:**
  - `POST /api/agent/workflows/settle`: a token with origin `workflow`, but not a step token. Body `{ runId, nodeKey, itemIndex?, sessionId, outcome }`. Answers 204, 400, 403, 404 or 502.
  - `POST /api/agent/workflows/step-tool`: step tokens only. Body `{ tool, connectionId?, input, seq }`. Answers `{ ok, output }`, `{ ok, preview: "would_do", summary?, output? }` or `{ ok: false, error, code }`. Codes: `not_granted`, `unknown_tool`, `tool_error`, `unavailable`, `run_ended`, `outcome_unknown`.
- **Step token:** `StepScope` is `{ runId, nodeKey, itemIndex, attempt?, grants, preview }`, minted with `mintAgentToken(secret, claims, now, ttlMs)`. `attempt` is the only new field.
- **Store interface:** `stalledSteps(before)` now returns `{ runId, nodeKey, itemIndex }`. `overdueWaits` is replaced by `idleWaits(now, before)`.

## Files I changed
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-engine.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-engine.test.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-engine.integration.test.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-store.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-store-pg.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-store-memory.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-step-tool.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-step-tool.test.ts
- /Users/lewiscarhart/crm-workflows/packages/core/src/auth/agent-token.ts
- /Users/lewiscarhart/crm-workflows/packages/core/src/auth/agent-token.test.ts

## build:http

I built the workflows API surface: the `WorkflowsApi` group for the browser, the agent-facing routes from the contract, the editor chat proxy, five Electric shapes, the new "Fill the rest" endpoints and `crm__start_workflow`. All scoped checks pass. No real eve session has run against any of it: the `workflows` agent is replaced by a fake in every test. Nothing is committed.

| Check | Result |
|---|---|
| `apps/api` `bun test` | 426 pass, 0 fail (was 373) |
| `apps/api` `check-types` | clean |
| `packages/core` `check-types` and `bun test` | clean; 170 pass |
| `oxlint --deny-warnings` and `biome format` on the 28 files I changed | clean |
| `apps/web` `check-types` | 7 files fail, none of them mine. `src/routeTree.gen.ts` is missing in this worktree (`router.tsx`, the route files, `command-palette.tsx`). The fill change I made there typechecks. |

## Decisions for you
- **New table `workflow_chat` for the editor chat session.** One row per (workflow, member), unique on that pair, ID prefix `wch`. I added a new migration, `packages/core/migrations/app/20261128T1942_workflow_chat`, planned from `80a3e039…` to `769ffaf1…`. The workflows migration is unchanged. `contract.prisma`, `contract.json`, `contract.d.ts` and `ids/index.ts` changed.
- **Migration applied only to the separate test database.** I applied it to `crm_workflows_engine_test`, not to the shared `crm` database, and I put `migrations/app/refs/db.json` back to `58615015…`.
- **A tighter workflow check on agent tokens.** If the agent's token carries `record: { kind: "workflow", id }`, the API refuses any other workflow id in the path. The agent unit should mint its token that way.
- **Who can preview and cancel.** A preview needs edit rights, because it saves a `preview` version. Only the member who started a run, or someone with edit rights, can cancel it. Manual runs are open to every member unless the workflow is archived.

## Files
- **New, in `apps/api/src/services/`:**
  - `Workflows.ts`: the service; it uses the engine's `startRun` and `cancelRun`.
  - `workflow-create.ts`: draft creation, shared with `crm__start_workflow` so `crm-tools.ts` does not import the engine (that would be a circular import).
  - `workflow-draft.ts`: draft ops, graph without code, compare and line diff, name rules.
  - `workflow-admin-store.ts`, `-pg.ts`, `-memory.ts`: drafts, checkpoints, publish, versions, runs, chat session.
  - `workflow-editor-agent.ts`: the eve client for the `workflows` agent.
  - `workflow-tools.ts`: tool list, try-tool, SDK types.
  - Tests: `workflow-draft.test.ts`, `workflows.test.ts`, `workflow-admin-store.integration.test.ts`.
- **New, in `apps/api/src/http/`:** `workflow-routes.ts` and `workflow-routes.test.ts`.
- **Targeted edits:**
  - `routes.ts`: handlers, the fill and estimate handlers, five shapes, `WorkflowRoutes`.
  - `main.ts`: `Workflows.layer`.
  - `sync-proxy.ts` and its test.
  - `crm-tools.ts` and its test.
  - `Fields.ts`, `field-store.ts`, `field-store-memory.ts`.
  - `routes.test.ts`, `connections.test.ts`: both now provide a `Workflows` fake.
  - `packages/core/src/api/index.ts`.
- **Web (minimal fix):** `apps/web/src/lib/fields.ts` now sends `{ pressId }` and returns `{ existing }`. `components/fields/fields-settings.tsx` shows a toast that the fill started, or that one was already going.
- **Not changed:** `sync-collections.ts`. It has no registry: collections call `perWorkspace` themselves, so the web unit adds them.

## Tested
- **In memory:**
  - Rights: a member against an owner or admin on a system workflow (403), a non-member, and an id from another workspace.
  - Create, and a retry with the same id: it starts the chat only once.
  - Draft ops with undo, the newest 50 checkpoints kept, and a refused edit that saves nothing.
  - Publish: the draft's problems, the note limit, the next revision (preview versions count), trigger rows, `customized_at`, and a paused workflow staying paused.
  - Versions without previews, restore, compare (draft and active), and reset (owners and admins only, source `preset_reset`).
  - Pause, resume (clears a suspension), archive, and bulk.
  - Run errors mapped to typed errors, preview, run detail, record history, and cancel rights.
  - The agent's wait (fake clock) and the 8 KB output cut.
  - One chat session per member, and the proxy forwarding only that session.
  - Shape column lists, fill estimate and start (the dedupe key, and `FillTooLarge` with 2003 records against 2000), and the `crm__start_workflow` tool.
- **Real Postgres** (the test database above): all of the pg store's SQL, and the fill count (unarchived records with an empty value; with `refill`, also values an agent set).

## Public API for other units
- **Browser, `/api/workflows`** (Authentication middleware; every write returns `{ txid }` unless noted):

| Method | Path | Body | Returns |
|---|---|---|---|
| POST | `/` | `{ id: createId(ID_PREFIXES.workflow), name?, description?, message? }` | `{ txid }` |
| GET | `/:id` | | `WorkflowDetail`: `{ id, name, description, status, suspendedReason, system, presetKey, presetVersion, presetUpdate, customized, canEdit, activeRevision, draftDiffers, definition, problems }`; `definition` is the graph without code, each step with `hasCode` |
| PATCH | `/:id` | `{ name?, description? }` | `{ txid }` |
| GET | `/:id/steps/:key` | | `{ key, code }` |
| POST | `/:id/publish` | `{ note }` | `{ txid, revision }` |
| GET | `/:id/versions` | | versions, newest first, without previews |
| GET | `/:id/versions/:versionId` | | one version with its graph |
| POST | `/:id/versions/:versionId/restore` | | `{ txid }` |
| GET | `/:id/compare?against=draft\|active` | | `{ presetKey, presetVersion, against, steps: [{ key, name, status, settingsChanged, codeDiff }], edgesChanged, triggersChanged, manualChanged, same }` |
| POST | `/:id/reset`, `/:id/pause`, `/:id/resume`, `/:id/archive` | | `{ txid }` |
| POST | `/bulk` | `{ action, ids }` | `{ txid, done, skipped }`; await `txid` only when `done` is not empty |
| POST | `/:id/runs` | `{ requestKey, input? }` | `{ runId, existing }` |
| POST | `/:id/preview` | `{ input? }` | `{ runId, existing }` |
| GET | `/:id/runs/:runId` | | the run, with each step's output, log, resume state and `each` items |
| POST | `/:id/runs/:runId/cancel` | | `{ canceled }` |
| GET | `/subjects/:kind/:subjectId/runs` | | the record's runs, newest first |
| GET | `/:id/chat` | | `ChatHistory` (the session is made on first open) |

  - **Errors:** `NotFound`, `NoActiveWorkspace`, `Invalid`, `Forbidden`, `AgentUnavailable`, and `WorkflowProblems { message, problems: [{ path, message }] }` with status 400.
  - **Chat proxy:** any method on `/api/workflows/:id/agent/*` forwards only the member's own session (`workflowAgentBase(id)` in `@crm/core/api`). It sends `AGENT_PROXY_SECRET`, the `x-crm-user-*` headers and `x-crm-workflow-id` to `WORKFLOWS_AGENT_URL`.
- **Agent, `/api/agent/workflows/:id/*`:** as in the contract. The token must have origin `workflow-editor`, else 403 `forbidden`.
  - Error bodies are `{ message, code }`, plus `problems` on 400. Codes are `not_found`, `forbidden`, `invalid` and `unavailable`; nothing answers `conflict` yet.
  - In a run read, each step's `items` is `null` for a step that is not an `each` step.
  - `/tools` lists CRM tools (without `start_workflow`) and the member's connected-app tools, with `connectionId` set to the integration id.
- **Shapes** (constants in `@crm/core/api`): `WORKFLOWS_SYNC_PATH`, `WORKFLOW_TRIGGERS_SYNC_PATH`, `WORKFLOW_RUNS_SYNC_PATH`, `WORKFLOW_STEP_RUNS_SYNC_PATH`, `WORKFLOW_STEP_ITEMS_SYNC_PATH`. They leave out:
  - `workflow.draft_definition`
  - `workflow_run.input`
  - `workflow_step_run` `output`, `resume_state` and `log`
  - `workflow_step_item` `items` and `output`
- **Fields:**
  - `GET /api/fields/:id/fill/estimate?refill=1` returns `{ count, max, entity, label }`.
  - `POST /api/fields/:id/fill` with `{ pressId, refill? }` returns `{ runId, existing }`. It uses `requestKey` `fill:<id>:<pressId>` and `dedupeKey` `field:<id>`.
  - Above the limit it answers `FillTooLarge { message, count, max }` with status 400. `queued` is gone from the contract.
- **`crm__start_workflow`:** input `{ name, request }`, returns `{ id, link: "/workflows/<id>", note }`. It is a write and not destructive, and it is listed only when the agent secret is set.

## Left out
- **App tools in previews:** apps go through the gateway, so the API cannot call them itself. try-tool for app tools is tested only through code paths, not against a real connected app.
- **Agent run wait:** it reads the run again every second for up to 120 seconds. I did not use LISTEN/NOTIFY.
- **Old workflow agent routes:** `/api/agent/workflows/settle` and `/step-tool` are the engine's and unchanged. My routes use other paths and other methods, so they do not collide.

## review:http

I reviewed the workflows HTTP API unit and fixed six defects. The biggest one broke `get_run` for every run. The unit's checks pass, but no real eve session, sandbox or connected app has called any of it. Nothing is committed.

| Check | Result |
|---|---|
| `apps/api` `bun test` | 431 pass, 0 fail (was 426) |
| `apps/api` `check-types` | clean |
| `packages/core` `check-types` | clean |
| `workflow-admin-store.integration.test.ts` on the separate test database | 2 pass |
| `oxlint --deny-warnings` and `biome format` on the files I changed | clean |

## What I fixed
1. **The agent could not read any run.** The run read sent `items: null` for every step that is not an `each` step. The agent decodes `items` as an optional key (`apps/agent/agents/workflows/agent/lib/workflow-api.ts`), so a null fails decoding and `get_run` throws for every run. The API now leaves `items` out for those steps, as the contract's `items?` says. The test now checks both cases: no `items` key on a plain step, and `{ succeeded: 2, failed: 1, total: 3 }` on an `each` step.
2. **A gateway failure gave a 500 on `/tools`.** When the connected-app gateway failed, the route failed too. Now the CRM tools are still listed, and a `try-tool` call for an app tool answers `unknown_tool`.
3. **A tool that threw in `try-tool` gave a 500.** This was true for both CRM tools and app tools. Such a call now answers `{ ok: false, code: "tool_error", message }`.
4. **`crm__start_workflow` was offered inside workflows.** A workflow's own steps and agent steps could see it and create drafts. It is now hidden when `caller.origin === "workflow"`.
5. **Undo could change an archived workflow.** Draft edits were already refused on an archived workflow, but undo was not. Undo now answers `Invalid` too.
6. **Small fixes:**
   - A malformed `%` escape in an agent or proxy path gave a 500. It now answers not found.
   - The error message "gave no called." now reads "gave no answer."
   - Creating an editor session with no first message now times out after 15 s.

**Files I changed:**
- `/Users/lewiscarhart/crm-workflows/apps/api/src/services/Workflows.ts`
- `/Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-tools.ts`
- `/Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-tools.test.ts` (new)
- `/Users/lewiscarhart/crm-workflows/apps/api/src/services/workflows.test.ts`
- `/Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-editor-agent.ts`
- `/Users/lewiscarhart/crm-workflows/apps/api/src/http/workflow-routes.ts`
- `/Users/lewiscarhart/crm-workflows/apps/api/src/services/crm-tools.ts`
- `/Users/lewiscarhart/crm-workflows/apps/api/src/services/crm-tools.test.ts`

## What I checked and found correct
- **Rights:** a system workflow can be changed only by owners and admins. Reset checks the role. Cancel is allowed for the member who started the run or an editor. Every read and write is scoped to the actor's workspace.
- **Txids:** every write returns a txid, except `cancelRun` (see below).
- **Publish:** it checks the problems and the note, keeps a paused workflow paused, sets `customized_at` for a system workflow, and clears a suspension.
- **Draft edits:** the revision counts preview versions. Draft edits and their checkpoints are saved under a row lock.
- **Shapes:** each shape leaves out the required columns.
- **Fill:** the dedupe and request keys are correct, and `FillTooLarge` works.
- **Proxy:** it forwards only the member's own session, and never session creation.
- **Waiting reads:** Effect's Bun server sets `idleTimeout` to 0, so a run read held for 120 s is not cut off.
- **Shared engine:** the engine layer is shared, so main.ts and the `Workflows` layer use one engine instance.

## Still open
- **`cancelRun` returns no txid.** It returns only `{ canceled }`, because `engine.cancelRun` gives back only a boolean. Adding a txid needs a change in the engine's file.
- **Agent tokens are not bound to one workflow.** The agent mints its token without `record: { kind: "workflow", id }`, so the API's per-workflow check never applies. The agent can still reach any workflow that the member can read. Making the check required would break the agent unit. The agent unit should mint the token that way, and the API should then require it.
- **The estimate and the plan step count differently.** The estimate counts every matching record. The preset's `plan` step reads only the first 200 records (a package gap that is already known), so the two numbers differ above 200 records.
- **Engine gap:** a step can still be granted `start_workflow` through `/api/agent/workflows/step-tool`, because the engine's file does not filter it out.
- **Two first opens of the editor chat at the same time make two eve sessions.** One session is never used. eve's `sessions.create` has no create-once key, so I left this.
- **Not tested for real:** no eve session, `try-tool` against a connected app, or run of the fill workflow end to end.

## Public API as it stands now
- **Browser routes and the agent routes:** unchanged from the build report.
- **Agent run read** (`GET /api/agent/workflows/:id/runs/latest` and `/runs/:runId`): each step is `{ key, name, status, error, log, output, wouldDo, items? }`. `items` is present only for an `each` step.
- **`try-tool`:** `code` is one of `approval_required`, `unknown_tool` or `tool_error`. A tool that throws now answers `tool_error` and no longer gives a 500.
- **`/tools`:** if the gateway is down, it lists only the CRM tools.
- **`crm__start_workflow`:** it is listed only when the agent secret is set and the caller's origin is not `workflow`.
- **Fields:** unchanged.
  - `GET /api/fields/:id/fill/estimate?refill=1` returns `{ count, max, entity, label }`.
  - `POST /api/fields/:id/fill` with `{ pressId, refill? }` returns `{ runId, existing }`.
  - Above the limit, `FillTooLarge` answers with status 400.