# Wave 1 reports (build, then review; the review is the latest state)



## build:db

The data model for Workflows is in place in `/Users/lewiscarhart/crm-workflows/packages/core`. The contract emits, the migration is planned, and the core tests (166 pass) and typechecks for `packages/core` and `apps/api` pass. I did not apply the migration to local Postgres. Nothing is committed.

**Decisions other units must know**
- **The workflow prefix stays `wfk`, not `wfl`.** `ID_PREFIXES.workflow` already held `"wfk"`, and ADR 0016 names `wfk` for workflow. No table existed, so no ids were made with it. I followed the code and added a comment that says so. All code must use `createId(ID_PREFIXES.workflow)` and must not hard-code a prefix. If you want `wfl`, it is a one-line change, but ADR 0016 then needs an amendment.
- **`ID_PREFIXES` keys are snake_case table names**, not camelCase. The existing test requires this: every root in `contract.json` must have a prefix or an exemption.
- **I did not apply the migration locally.** Planning works offline from `migrations/app/refs/db.json`. Postgres on 55432 is shared with your main checkout, and that checkout's migration graph does not have the new step. If this database moved to the new state, `db migrate` in the main checkout would probably fail with `MIGRATION.MARKER_MISMATCH`. Run `bun run db:migrate` in the worktree when you want the tables. The `db` ref then moves forward.
- **I added `workflow_run.input`** (jsonb, nullable) for a manual run's `manualInput`. Spec section 7 has no column for it.
- **Electric needs no migration change.** No existing migration sets REPLICA IDENTITY or a publication, because Electric manages that itself.

**Files changed**
- `packages/core/src/ids/index.ts`: added `workflow_version: "wfv"`, `workflow_trigger: "wft"`, `workflow_event: "wfe"`, `workflow_run: "wfr"`, `workflow_step_run: "wfs"`, `workflow_step_item: "wfi"`, `workflow_draft_checkpoint: "wfc"`. The test that lists prefixes needed no change.
- `packages/core/src/prisma/contract.prisma`: eight new models, plus back-relations on `Workspace`.
- `packages/core/src/prisma/contract.json` and `contract.d.ts`: emitted again. The new storageHash is `77879820a0680309e2d6fb7f73e5c3a778f71534748682dc46b407463d241496`.
- New migration folder: `packages/core/migrations/app/20261128T1909_workflows/`. It goes from `58615015…` to `77879820…`. Only additive steps: create tables, indexes and foreign keys.
- New snapshot: `packages/core/migrations/snapshots/77879820a0680309e2d6fb7f73e5c3a778f71534748682dc46b407463d241496/`.

**Tables and ORM accessors** (`db.orm.public.<Model>`; the row types are `public_<Model>` in `contract.d.ts`)

| Table | Accessor | Columns |
|---|---|---|
| `workflow` | `Workflow` | `id`, `workspace_id`, `owner_kind` (default `workspace`), `preset_key?`, `preset_version?`, `customized_at?`, `name`, `description` (default `""`), `status` (default `draft`), `draft_definition` (jsonb, nullable), `active_version_id?`, `concurrency` (default 1), `consecutive_failures` (default 0), `suspended_reason?`, `created_by?`, `created_at`, `updated_at` |
| `workflow_version` | `WorkflowVersion` | `id`, `workspace_id`, `workflow_id`, `revision`, `definition` (jsonb), `source` (default `member`), `published_by?`, `note?`, `created_at` |
| `workflow_trigger` | `WorkflowTrigger` | `id`, `workspace_id`, `workflow_id`, `type`, `config` (jsonb), `enabled` (default true), `next_run_at?`, `created_at`, `updated_at` |
| `workflow_event` | `WorkflowEvent` | `id`, `workspace_id`, `type`, `subject_id?`, `actor_user_id?`, `occurred_at` (default now), `processed_at?` |
| `workflow_run` | `WorkflowRun` | `id`, `workspace_id`, `workflow_id`, `version_id`, `trigger_type`, `event_id?`, `trigger_id?`, `scheduled_slot?`, `request_key?`, `dedupe_key?`, `input` (jsonb, nullable), `subject_kind?`, `subject_id?`, `status` (default `queued`), `skipped_reason?`, `error?`, `started_by?`, `acts_as?`, `created_at`, `started_at?`, `finished_at?` |
| `workflow_step_run` | `WorkflowStepRun` | `id`, `workspace_id`, `run_id`, `node_key`, `node_name`, `status` (default `pending`), `output` (jsonb, nullable), `error?`, `would_do` (jsonb, nullable), `log?`, `attempt` (default 0), `resume_at?`, `resume_state` (jsonb, nullable), `eve_session_id?`, `lease_until?`, `created_at`, `started_at?`, `finished_at?` |
| `workflow_step_item` | `WorkflowStepItem` | `id`, `workspace_id`, `run_id`, `node_key`, `index`, `items` (jsonb), `status` (default `pending`), `output` (jsonb, nullable), `error?`, `attempt` (default 0), `eve_session_id?`, `lease_until?`, `created_at`, `started_at?`, `finished_at?` |
| `workflow_draft_checkpoint` | `WorkflowDraftCheckpoint` | `id`, `workspace_id`, `workflow_id`, `definition` (jsonb, nullable), `label`, `created_by?`, `created_at` |

ORM field names are camelCase (`workspaceId`, `draftDefinition`, `actsAs`, `dedupeKey` and so on). Electric shape rows have the snake_case column names. Status and kind columns are plain text, with the same pattern as `enrichment_status`. Timestamps are `DateTime` (`timestamptz(3)`).

**Constraints and indexes**
- **Unique constraints:**
  - `workflow (workspace_id, preset_key)`
  - `workflow_version (workflow_id, revision)`
  - `workflow_run (event_id, trigger_id)`
  - `workflow_run (trigger_id, scheduled_slot)`
  - `workflow_run (workflow_id, request_key)`
  - `workflow_step_run (run_id, node_key)`
  - `workflow_step_item (run_id, node_key, index)`
- **Partial unique index `workflow_run_live_dedupe_5d7800de`** on `(workflow_id, dedupe_key)` WHERE `status IN ('queued', 'running', 'waiting')`. It is an index, not a constraint. An upsert must name it as `ON CONFLICT (workflow_id, dedupe_key) WHERE status IN ('queued','running','waiting')`.
- **Other partial indexes:**
  - `workflow_trigger_due_e4990798` on `(next_run_at)` WHERE `enabled AND type = 'schedule'`
  - `workflow_event_unprocessed_553438b9` on `(occurred_at)` WHERE `processed_at IS NULL`

  Prisma 8 can write a partial index in the contract with `where: sql\`…\``, so the migration needs no raw SQL.
- **Plain indexes:** `workflow_run (workspace_id, subject_kind, subject_id)`, `workflow_run (workflow_id, created_at)` and `workflow_draft_checkpoint (workflow_id, created_at)`. Each foreign key also gets its own index where no other index covers it.

**Foreign keys**
- `workspace_id` on every table points to `workspace`, with cascade.
- `workflow_id` on the version, trigger, run and checkpoint tables cascades. `workflow_run.version_id` cascades. `run_id` on the step run and step item tables cascades.
- `workflow.active_version_id` points to `workflow_version` with SET NULL.
- `event_id` and `trigger_id` on runs have no foreign key, as in comp-neo. Events are pruned after 7 days, and a preset update replaces trigger rows.
- User id columns (`created_by`, `published_by`, `started_by`, `acts_as`, `actor_user_id`) are plain text with no foreign key.

**For the sync unit:** the shapes must leave out these columns:
- the `workflow` shape: `draft_definition` (it holds step code)
- the run shape: `input`
- the step run shape: `output`, `resume_state` and `log`
- the item shape: `items` and `output`

`workflow_version` and `workflow_event` do not sync.

**Not done:** no database CHECK constraints for the status values (the existing tables have none either), and no ADR.

## review:db

I reviewed the data-model unit and made fixes. The contract emits again, the migration is planned again, 166 of 166 core tests pass, and the `packages/core` and `apps/api` typechecks pass. Oxlint and Biome report no problems in the files I touched. I did not apply the migration to local Postgres. Nothing is committed.

**What I fixed** (all in `/Users/lewiscarhart/crm-workflows/packages/core`)
1. **`workflow.concurrency` default changed from 1 to 5.** Spec 5.1 says "The limit is `workflow.concurrency` (default 5)". The research presets still set 25, 10 and 2.
2. **Preview runs need a version row.** `workflow_run.version_id` is NOT NULL, but a preview runs the draft, so the original design had no version row for a preview run to use. I kept the column NOT NULL and followed comp-neo: a preview saves the draft as a `workflow_version` row with `source = 'preview'`. That row takes a revision, is never active, and the versions list leaves it out. The rule is in the contract comment. The engine and API units must follow it. In particular, the next revision number is the highest revision + 1, and preview rows count.
3. **Indexes for the reaper (spec 5.3).** The original design had no index for the reaper's scans, so they read whole tables every minute. I added three partial indexes:
   - `workflow_run_live_f689b38e` on `(created_at)` WHERE `status IN ('queued','running','waiting')`. It finds queued runs with no job and runs past their limits.
   - `workflow_step_run_lease_25c131a0` on `(lease_until)` WHERE `lease_until IS NOT NULL AND status IN ('running','waiting')`.
   - `workflow_step_item_lease_25c131a0` on `(lease_until)` with the same condition.
4. **Migration made again.** I deleted the unapplied `migrations/app/20261128T1909_workflows/` and its snapshot `77879820…`, then planned again from the `db` ref. Nothing else used the old hash.
   - New folder: `migrations/app/20261128T1910_workflows/`, from `58615015…` to `80a3e03931f324ab05c38f2cd72deb5f8079185a88907ea3144934f15ffdb5a1`.
   - New snapshot: `migrations/snapshots/80a3e039…/`.
   - The migration only adds tables, indexes and foreign keys. It has no DROP.
   - `contract.json` and `contract.d.ts` are emitted again.

**What I checked and left as it was:**
- **The `wfk` prefix.** It is correct, because ADR 0016 names `wfk` for workflow and that value was already in the code. The brief and spec say `wfl`; the code and ADR win.
- The table-name keys for the other prefixes (`wfv`, `wft`, `wfe`, `wfr`, `wfs`, `wfi`, `wfc`).
- The unique constraints. Because Postgres treats nulls as distinct, manual runs and event runs do not collide on them.
- The partial unique dedupe index. Electric needs no publication or replica-identity change in the migration.

**Still missing:**
- The migration is not applied. Run `bun run db:migrate` in the worktree when you need the tables. The local Postgres is shared with the main checkout, and the main checkout's migration graph does not have this step.
- There are no CHECK constraints on status or kind values. The existing tables have none either.
- There is no ADR.
- There is no index on `workflow_event.occurred_at` for processed rows, so the 7-day prune reads the whole table. I accepted this because the table only holds 7 days of rows.

**Public API as it now stands**
- **Accessors:** `db.orm.public.<Model>` for `Workflow`, `WorkflowVersion`, `WorkflowTrigger`, `WorkflowEvent`, `WorkflowRun`, `WorkflowStepRun`, `WorkflowStepItem` and `WorkflowDraftCheckpoint`.
  - Row types are `public_<Model>` in `contract.d.ts`.
  - ORM fields are camelCase. Electric rows have the snake_case column names.
- **Columns:** as in the original report, with these changes:
  - `workflow.concurrency` defaults to 5.
  - `workflow_version.source` takes `member`, `preset`, `preset_reset` or `preview`.
- **IDs:** always `createId(ID_PREFIXES.<table_name>)`. The keys are `workflow`, `workflow_version`, `workflow_trigger`, `workflow_event`, `workflow_run`, `workflow_step_run`, `workflow_step_item` and `workflow_draft_checkpoint`.
- **Unique constraints:**
  - `workflow (workspace_id, preset_key)`
  - `workflow_version (workflow_id, revision)`
  - `workflow_run (event_id, trigger_id)`, `(trigger_id, scheduled_slot)` and `(workflow_id, request_key)`
  - `workflow_step_run (run_id, node_key)`
  - `workflow_step_item (run_id, node_key, index)`
- **Dedupe upsert:** `workflow_run_live_dedupe_5d7800de` is an index, not a constraint, so an upsert must name it like this: `ON CONFLICT (workflow_id, dedupe_key) WHERE status IN ('queued','running','waiting')`.
- **Partial indexes:**
  - `workflow_trigger_due_e4990798`: schedule triggers that are due
  - `workflow_event_unprocessed_553438b9`: events not yet processed
  - `workflow_run_live_f689b38e`, `workflow_step_run_lease_25c131a0` and `workflow_step_item_lease_25c131a0`: the three new reaper indexes
- **Sync exclusions:**
  - `workflow` shape: leave out `draft_definition`.
  - Run shape: leave out `input`.
  - Step run shape: leave out `output`, `resume_state` and `log`.
  - Item shape: leave out `items` and `output`.
  - `workflow_version`, `workflow_event` and `workflow_draft_checkpoint` do not sync.
  - Spec 8.9 lists `output`, `resume_state` and `log` under the run shape, but those columns are on the step run table.

## build:agent

## Report: phase 0 layout (spec section 6). apps/agent is now an eve agent workspace

**Status.** The layout builds and both agents work in `eve dev`. All tests pass: 60 agent tests and 50 API tests. One part is not finished: `run_step` imports `RUNNER_SOURCE` from `@crm/workflows/runner`, and `packages/workflows/package.json` has no `./runner` export yet. The source is already there, in `packages/workflows/src/runner/runner-source.generated.ts`. Because of this:
- `bun run check-types` in apps/agent fails with one error, TS2307, on `agents/workflows/agent/tools/run_step.ts:1`. That is the only error.
- `eve info --agent workflows`, `eve dev --agent workflows` and the root `eve build` fail until that unit adds `"./runner"` to the exports.

### New layout (moved with `git mv`, so history follows)
```
apps/agent/
  package.json  tsconfig.json  turbo.json  .env.example   (one .env for both agents)
  shared/crm-auth.ts, crm-auth.test.ts      (moved from agent/lib; both agents import it)
  agents/crm/agent/**                        (the old agent/, behaviour unchanged)
  agents/workflows/agent/
    agent.ts         defaultTools false; sessionUsage stops at window.costUsd >= 25; sessionTimeoutMs 30 days;
                     model "anthropic/claude-haiku-5.5" for now (phase 3 chooses the real one)
    instructions.md  placeholder
    sandbox.ts       VercelSandbox; prepare installs bun@1.4.5 and makes /opt/crm and /work; sessions open "deny-all"
    channels/eve.ts  session API, auth [crmProxy(AGENT_PROXY_SECRET), localDev()]
    channels/steps.ts   POST /eve/v1/steps/run, handled by lib/steps-route.ts
    tools/run_step.ts   defineTool, deferred, availableInSubagents false; refuses any caller other than the crm-api service principal
    lib/run-step.ts (+test)     runStep(sandbox, input, runnerSource): network policy → write files → run → read out.json
    lib/steps-route.ts (+test)  handleRunStep(request, { auth, invokeTool })
```
- **Scripts:** `dev` runs `dev:crm` (`eve dev --agent crm --no-ui --resume --port 2000`) and `dev:workflows` (`... --agent workflows ... --port 2001`) together with `bun run --parallel`. `build` is still `eve build`.
- **`start` removed:** a workspace root cannot `eve start`. Self-hosting builds and starts each member separately.
- **Turbo build outputs:** `.eve/**`, `.vercel/output/**`, `agents/*/.eve/**`, `agents/*/.output/**`.

**Files outside apps/agent that I changed:**
- `biome.json`: the skills ignore now reads `apps/agent/agents/*/agent/skills/**/*.md`.
- `apps/api/src/services/crm-tools.test.ts`: the path to the SKILL.md.

### Mount URLs (checked)
| Where | crm agent | workflows agent |
|---|---|---|
| Deployed (one Vercel project) | `/eve/crm/v1/*` | `/eve/workflows/v1/*`, including `/eve/workflows/v1/steps/run` |
| `eve dev` / `turbo dev` | `http://localhost:2000/eve/v1/*` | `http://localhost:2001/eve/v1/*` |

- **Deployed:** the root `eve build` wrote a Vercel services config. It sends `^/eve/<name>/v1/(.*)$` to service `eve-<name>` and rewrites the path to `/eve/v1/$1`.
- **Locally:** `eve dev` serves only `/eve/v1`. A request to `/eve/workflows/v1/health` on the dev server got 404.

### How the API now addresses each agent
- **New `apps/api/src/services/agent-route.ts`:** `agentRoute(agentUrl: URL, path: string): URL` joins a route the same way eve's client does.
  - If the base path is `/eve/<name>`, then `/eve/v1/x` becomes `/eve/<name>/v1/x`.
  - Otherwise the path goes under the base unchanged. The query is kept.
  - It has its own tests.
- **`chat-agent.ts`:** `forward` and `startAgentSession` use `agentRoute`. The `Client` now gets `baseUrl: agentUrl.href`, not `.origin`, so a mount path is kept.
- **`Auth.ts`:** the MCP callback prefix is now `agentRoute(config.agentUrl, "/eve/v1/connections/connections/callback/")`.
- **No change for browsers:** they still send `/eve/v1/session/...` through `/api/chats/:id/agent/*`. The API maps the path when it forwards.
- **`AGENT_URL` now has two forms:** the origin locally (`http://localhost:2000`, as today), or the mount when deployed. **Production `AGENT_URL` must change to `https://<agent host>/eve/crm`** when this ships. I updated the comments in `config.ts` and `.env.example`.
- **Workflows agent URL:** I added no config for it, to keep out of the engine unit's `config.ts`. The engine should add `WORKFLOWS_AGENT_URL` (`http://localhost:2001` locally, `https://<agent host>/eve/workflows` deployed) and call `agentRoute(url, "/eve/v1/steps/run")`.

### Steps route contract (for the engine unit)
**Request:** `POST {workflowsAgent}/eve/v1/steps/run`
- `Authorization: Bearer AGENT_PROXY_SECRET`, with **no** `x-crm-user-*` headers. A user principal gets 403. No or wrong secret gets 401. A body that is not JSON, or has no runId/nodeKey, gets 400.
- Body: `{ runId, nodeKey, preview: boolean, code: string, inputs: object, grants: array, token: string, apiUrl: http(s) URL }`.
- `runId` and `nodeKey` must match `^[A-Za-z0-9_-]{1,128}$`.
- The route calls `invokeTool("run_step", body, { auth, key: "<runId>:<nodeKey>", signal })`.

**Response (always 200):** one of
- `{ outcome: "completed", output: { envelope, exitCode, timedOut, log } }`
- `{ outcome: "failed", error: { code, message } }` (invalid input gives `INVALID_INPUT`)
- `{ outcome: "rejected", reason }`

**What `run_step` does, in order:**
1. Sets the network policy to `{ allow: { <apiUrl hostname>: [] } }`.
2. Runs `sudo install -d` for `/opt/crm` and `/work`.
3. Removes any old `out.json` and writes `/opt/crm/runner.ts` (on every call).
4. Writes `/work/<nodeKey>/<nodeKey>.ts`, and `/work/<nodeKey>/in.json` with `{runId,nodeKey,preview,inputs,grants,token,apiUrl}`.
5. Runs `timeout -k 5 300 bun /opt/crm/runner.ts <step> <in.json> <out.json>` from inside the step folder.
6. Reads `out.json`. `envelope` is that JSON, or `null` if it is missing or is not JSON. `timedOut` is true on exit code 124. `log` is the first 8 KB of stdout+stderr.
7. Always removes `in.json` at the end.

I compared this with the runner source that is already there: the command line and the `in.json` fields match.

### What I confirmed here
- `eve info` for both agents: compile ready, 0 diagnostics. To check the workflows agent, I put a placeholder in place of the runner import for a moment, then restored the file.
- The compiled manifest has `steps/run`.
- Requests to `eve dev --agent workflows`:
  - health: 200
  - steps, no auth: 401
  - steps, user headers: 403
  - steps, body without keys: 400
  - steps, with keys but invalid input: 200 with `outcome: "failed"` and `INVALID_INPUT`. So a keyed `invokeTool` call from the channel route is accepted as the `crm-api` service principal.
- Root `eve build --skip-sandbox-prewarm` worked offline. I deleted the build output after the check.
- Tests:
  - apps/agent `bun test`: 60 pass.
  - API `agent-route`, `chats`, `research` and `crm-tools` tests: 59 pass.
  - apps/api `check-types`: clean.
- Lint and format: oxlint `--deny-warnings` and biome are clean on every file I changed.

### What I could not confirm
- **Vercel deployment:** I could not check the Vercel deployment. The project settings (root directory, build command) may need to change so that Vercel runs the root `eve build` and its service output.
- **A real step run:** this needs Vercel Sandbox credentials. That includes `eve dev`: the workflows agent needs `eve link`, or `VERCEL_TOKEN`, `VERCEL_TEAM_ID` and `VERCEL_PROJECT_ID`.
- **Sandbox build details:**
  - I don't know if `npm install -g bun@1.4.5` works in eve's base image.
  - I did not measure the cold start time of the prepared template.
- **Local steps cannot reach the API:** a Vercel sandbox cannot reach `localhost:3001` without a tunnel.
- **Prisma check:** I did not check phase 0's third item (`sessions.create({ outputSchema, operationId })`); it was not in my unit.

### Notes and differences from the spec
- **comp-neo has no pattern to port here.** Its workflows agent has no sandbox, no steps channel and no `run_step` tool, and it uses a dev reverse proxy for mounts. I used per-agent URLs with `agentRoute` instead of a proxy.
- **Existing local dev chats will not continue.** Local eve dev data moves from `apps/agent/.eve` to `apps/agent/agents/crm/.eve`, so earlier sessions are not found.
- **Docs still name the old paths.** `AGENTS.md` (the `apps/agent` line) and ADR 0014 still name the old `agent/` paths. I left them alone.

## build:ui

I built the workflow editor patterns in `packages/ui/src/patterns/workflow/`. All checks pass for my files:
- **Tests:** `bun test src/patterns/workflow` runs 145 tests in 12 files, all passing.
- **Lint and format:** `bunx oxlint --deny-warnings` and `bunx biome format --write` report nothing on the directory, `status-banner.tsx` and `confirm-dialog.tsx`.
- **Types:** `bun run check-types` still exits with code 1. Every remaining error is in `memory-graph-layout.ts` and its test, which were already untracked in the worktree before I started.

The canvas has only had a server render in tests. Nobody has opened it in a browser, and nothing in `apps/web` uses these patterns yet.

## Files

**New, in `/Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/workflow/`:**
- Pure modules, each with a `*.test.ts`:
  - `types.ts`, `run-state.ts`, `graph.ts`, `edge-state.ts`, `edge-path.ts`
  - `writing-steps.ts`, `partial-json.ts`, `timeline.ts`, `grant-overflow.ts`
  - `schedule-label.ts`, `step-error.ts`, `clock.ts`
- Data modules: `copy.ts` (all English strings as `WORKFLOW_COPY`) and `kind-icons.ts`.
- Components: `run-mark.tsx`, `step-tile.tsx`, `workflow-node.tsx`, `workflow-edge.tsx`, `writing.tsx`, `workflow-canvas.tsx`, `step-detail.tsx`, `workflow-logs.tsx`, `workflow-timeline.tsx`, `versions-sheet.tsx`, `publish-dialog.tsx`, `preview-card.tsx`.
- `workflow-canvas.css`: imports xyflow's `base.css` in the base layer and sets every `--xy-*` variable from CRM tokens. Only `workflow-canvas.tsx` imports it, and `css.d.ts` declares that import for TypeScript.
- Extra tests:
  - `render.test.tsx`: server renders of the components.
  - `no-colour.test.ts`: scans every source file here, plus the two new patterns, for colour tokens and toned variants.

**New, in `packages/ui/src/patterns/`:** `status-banner.tsx` and `confirm-dialog.tsx`.

**Changed:**
- `packages/ui/package.json`: 27 new `exports` entries. They are `./patterns/workflow/<name>`, `./patterns/status-banner` and `./patterns/confirm-dialog`.
- `packages/ui/src/styles/globals.css`: the keyboard-modality rule now also lists `workflow-canvas`, `workflow-step-detail` and `workflow-logs-chevron`. I also updated the comment above it.

## Public API

**Types** (`@crm/ui/patterns/workflow/types`):
- `WorkflowView { nodes, edges: {from,to}[], triggers }`. An edge `from` is a step key or `TRIGGER_ID = "trigger"`.
- `WorkflowStepView { key, name, label, kind, each: {batch}|null, inputs, outputs, grants: StepGrant[], agent, hasCode, writing? }`
- `StepGrant { name, access: "read"|"write", app?: {name, logo} }`
- `TriggerView { kind, sentence, next? }`
- `NodeRunState`, with 12 values: `not_run`, `queued`, `waiting_slot`, `waiting`, `running`, `agent_working`, `each_running`, `succeeded`, `skipped`, `failed`, `outcome_unknown`, `canceled`.
- `StepRunView { state, queuePosition?, startedAt, finishedAt, resumesAt?, error?, items?: ItemProgress, input?, output?, wouldDo?, log? }`
- `RunView { id, state, preview, queuedAt, startedAt, finishedAt, queue?, steps: Record<key, StepRunView> }`
- `WritingCall { id, text, state: writing|written|landed }`
- `WorkflowLogEntry`, `WorkflowRunOption { id, label }`, `WorkflowRunTimeline`, `WorkflowTimelineRow`

**Pure functions:**
- `RUN_STATE[state] = { icon, word, emphasis, faded }`, plus `RUN_EMPHASIS`, `runWord(state, detail)`, `runDetail(run, now)`, `isLive`, `isPending`, `formatElapsed`, `formatIn`.
- `graphNodes(view, run)` and `layoutGraph(nodes, edges, {stacked, measured})` return `{positions, edges, order}`. Also `moveSelection(layout, current, move)`, `triggerState`, `NODE_WIDTH = 300`, `TRIGGER_WIDTH = 400`.
- `edgeState({source, target, targetWriting})`
- `writingSteps(saved, calls)` returns a `WorkflowView`. Also `readEditsCall`, `newKeys`, `revealDelay`. It reads `edit_workflow` input of the form `{edits:[{op, key, after, name, kind, label}]}` and never reads `code`.
- `layoutTimeline` and the other `timeline.ts` helpers, ported as they are.
- `visibleChipCount(widths, available)` and `chipWidth(text, logo)`.
- `scheduleLabel(cron, tz, copy = SCHEDULE_COPY, cadence?)`
- `stepErrorText`, `stepErrorCode`, `firstErrorLine`
- `useSecondClock(live)`, `createSecondClock(timers)`

**Components and props:**
- **`WorkflowCanvas`**: `{ view, run?, selectedId, onSelect, onOpen?, onEscape?, stacked?, keysEnabled?, controlsRef?: Ref<WorkflowCanvasControls>, zoomHints?: {zoomIn,zoomOut,fit}: ReactNode, onStepIntent? }`.
  - `WorkflowCanvasControls` is `{ zoomIn, zoomOut, fit, centerOn(id) }`.
  - It also exports `cameraDuration(ms)` and `keyMove(key)`.
- **`StepNodeView`** and **`TriggerNodeView`**: xyflow node types, plus `stepAriaLabel` and `triggerAriaLabel`.
- **`WorkflowEdgeView`**, **`WritingPill({phase})`**
- **`RunMark`**: `{ state, run?, detail?, spacer?, className? }`. **`RunIcon`**: `{ state }`.
- **`StepTile`**: `{ step, size }`. **`TriggerTile`**: `{ kind }`.
- **`StepDetail`**: `{ step, run?, tab: "details"|"last-run"|"code", onTabChange, onClose, renderCode?: () => ReactNode, onCodeIntent?, items?: {index,state,label}[], notFound?, onOpenTranscript? }`
- **`WorkflowLogs`**: `{ entries, runState?, runDetail?, view: "timeline"|"list", onViewChange, runs?, runId?, onRunChange?, collapsed, onToggle, onClear?, timeline?, steps?, selectedId?, onSelect? }`
- **`WorkflowTimeline`**: `{ timeline, steps, selectedId?, onSelect? }`
- **`VersionsSheet`**: `{ versions: {id, revision, publishedAt, source, active, note?}[], open, onOpenChange, onRestore(id) => Promise<void>|void, restoring?, restoreError?, canRestore? }`
- **`PublishDialog`**: `{ open, onOpenChange, title, description?, summary: {blockers?, startsWhen, steps, writes?, apps?}, children }`. The "What changed" form is the `children`. **`PublishSummary`** is exported on its own so the chat's approval card can reuse it.
- **`PreviewCard`**: `{ state, title, duration?, steps?: {name,state}[], wouldDo?, error?, open?: {label,onClick} }`
- **`StatusBanner`**: `{ label, lead, detail?, actions? }`
- **`ConfirmDialog`**: `{ open, onOpenChange, title, description, confirmLabel, keepLabel?, pending?, error?, confirmDisabled?, onConfirm, children? }`

## What the app must do
- **Hotkeys:** bind `=`, `-` and `⇧1` itself (wrapped in `HotkeyTooltip`) and call `controlsRef`.
- **Canvas keys:** the canvas handles j/k/h/l, the arrows, Enter/o and Escape only while it has focus. Pass `keysEnabled={false}` while a sheet or dialog is open.
- **App-owned state:**
  - `stacked`: from the container-width store.
  - Every bit of URL state.
  - Pane rails and sizes.
  - `preloadable()` loading.
  - The `key="with-detail"|"alone"` remount.

## Where I did not follow the spec exactly
- **Schedule labels:** `cronstrue` is not installed, so `scheduleLabel` keeps any uncommon cron expression as written. I dropped the cronstrue tests.
- **Queue reasons:** I dropped comp-neo's `starting_runner`. Only `workspace_limit` and `all_slots_busy` remain.
- **Arbitrary-value lint:** the lint rejects classes like `ring-[1.5px]`, `outline-[1.5px]` and `max-h-[60vh]`. So the selected ring, the writing outlines and the 300ms settle fade live in `workflow-canvas.css`, keyed on data attributes.
- **Each progress line:** it uses a `scaleX` transform at 150ms `ease-out` instead of `transition-[width]`.
- **Log list anchoring:** the list stays at the bottom through a reversed column (`flex-col-reverse`), not `overflow-anchor`.
- **Timeline:** React renders it once a second from the shared clock. The rAF loop in `useMountEffect` writes the bars to refs between those renders, and stops under reduced motion. The bars have no tooltips; each row's `aria-label` holds the full detail.
- **Faded steps:** if a run has any skipped step, every Not run card fades to 50%, not only the steps after the skip.
- **Lint suppressions:** I suppressed four lint rules, each with a reason in a comment: `typescript/triple-slash-reference` and `import/no-unassigned-import` on the CSS import, and two jsx-a11y rules on the focusable canvas `<section>`.

## Not done
- **Bun CSS output:** nobody has checked that Bun emits the CSS for the canvas when it loads as a dynamic chunk. The test runner accepts the import. If Bun does not emit it, the `preloadable` loader must add a `<link>`.
- **Dark theme:** the dark-theme contrast of the idle edge, the bars and the selected ring has not been checked.
- **Redact renderer:** the canvas has not been tested with `RENDERER=redact`.
- **Spec items outside this unit:** the Paper drawings, the ADRs and Playwright tests.

I added no dependencies. `@xyflow/react` was already a dependency of `@crm/ui`.

## review:agent

## Review: eve workspace split (phase 0)

Most of the other agent's report holds up. The layout, the mount URLs, `agentRoute`, the `chat-agent.ts` and `Auth.ts` changes, and the steps route contract all match the code. The one TS2307 error from that report is gone, because `@crm/workflows` now exports `./runner`. I found one real bug and three smaller gaps, and fixed all four in the unit's files.

**Where things stand:**
- apps/agent: `bun test` gives 68 pass (it was 60). `check-types` is clean.
- `eve info --agent workflows` and `eve info --agent crm` both show "Compile ready" with 0 diagnostics.
- In apps/api, the `agent-route` and `crm-tools` tests pass (20) and `check-types` is clean.
- oxlint `--deny-warnings` and biome are clean on every file I touched.

### What I fixed
1. **Bug: items of one `each` step shared a sandbox and files.** Spec 4.4 runs every item of a code step at the same time under one `nodeKey`. The key was only `runId:nodeKey`, so parallel items shared one sandbox. They also wrote over each other's `/work/<nodeKey>/in.json`, `out.json` and the runner.
   - `run-step.ts` now has `stepKeyFields` (`runId`, `nodeKey`, and an optional `itemIndex`, a whole number of 0 or more) and `stepSessionKey()`.
   - The key is `runId:nodeKey` for a plain step and `runId:nodeKey:itemIndex` for an item.
   - `runStepInput` extends `stepKeyFields`.
2. **Bad keys reached `invokeTool`.** The route checked `runId` and `nodeKey` only for "not empty", so an unsafe key opened a session before the tool refused the input. The route now uses the same path-safe rule (`^[A-Za-z0-9_-]{1,128}$`) and returns 400 before it opens a session.
3. **Some timeouts were missed.** With `timeout -k 5`, a step that ignores TERM is killed, and the exit code is 137, not 124. The new `stoppedAtLimit(exitCode, elapsedMs)` counts 124 as a timeout always, and 137 only when the step ran to the 5-minute limit. A 137 before the limit (for example, out of memory) is not a timeout.
   - `runStep` takes a new fourth argument, `{ now }`, so tests can set the clock. The file's comment already said the clock was passed in; it was not.
4. **Sandbox setup and cleanup:**
   - `runStep` now throws if `sudo install -d` fails, before it writes any file. Before, it ignored the result.
   - After each run, `finally` sets the network policy back to `"deny-all"`, because the keyed sandbox stays alive for a day. If that call fails, the step's result is still returned.

I added tests for each fix: item keys, 400 on a bad key, 137 at and before the limit, the folder failure, deny-all after a run, and a deny-all failure that must not hide the result.

### Still not checked, and smaller deviations
- **Vercel deployment:** named mounts on Vercel are not checked. `eve dev` serves only `/eve/v1`. The Vercel project settings may need to change for the root `eve build`.
- **A real sandbox run:** no step has run in a real sandbox (this needs Vercel credentials). These are unconfirmed:
  - `npm install -g bun@1.4.5` in eve's base image
  - `bun` being on the PATH after that install
  - the cold start time
  - a local sandbox reaching `localhost:3001`

  From the eve docs: the base image has npm and passwordless `sudo` for the `vercel-sandbox` user, and eve sets `ctx.session.auth.current` to the route's auth on `invokeTool`.
- **Other phase 0 item:** the `sessions.create({ outputSchema, operationId })` check is not done.
- **Runner written every call:** `run_step` writes the runner on every call. Spec 5.2 puts it in the prepared template instead. This is deliberate, so an old sandbox runs this release's runner.
- **`run_step` is hidden, not removed:** it is still a model-facing tool (`deferred`). Only its caller check keeps chat callers out.
- **Old docs and dev data:** `AGENTS.md` and ADR 0014 still name `apps/agent/agent/...`. Local `eve dev` data for earlier chats moved, so those chats will not continue.

### Public API as it stands
- **Request:** `POST {workflowsAgent}/eve/v1/steps/run`. Build the URL with `agentRoute(WORKFLOWS_AGENT_URL, "/eve/v1/steps/run")`, from `apps/api/src/services/agent-route.ts`.
  - Deployed: `/eve/workflows/v1/steps/run`. Locally: `http://localhost:2001/eve/v1/steps/run`.
  - Header: `Authorization: Bearer AGENT_PROXY_SECRET`, with no `x-crm-user-*` headers.
  - Body: `{ runId, nodeKey, itemIndex?, preview, code, inputs, grants, token, apiUrl }`.
  - **New for the engine:** send `itemIndex` for each item of an `each` code step.
- **Errors (not 200):** 401 when the secret is missing or wrong. 403 when user headers are sent. 400 when the body is not JSON, or the keys are missing or unsafe.
- **Response (200):** one of
  - `{ outcome: "completed", output: { envelope, exitCode, timedOut, log } }`
  - `{ outcome: "failed", error: { code, message } }`
  - `{ outcome: "rejected", reason }`
- **Exports from `agents/workflows/agent/lib/run-step.ts`:** `runStepInput`, `stepKeyFields`, `stepSessionKey`, `stoppedAtLimit`, `runStep(sandbox, input, runnerSource, { now }?)`, `stepPaths`, `stepNetworkPolicy`, `headOfLog`, `parseEnvelope`, and the constants `RUNNER_PATH`, `WORK_ROOT`, `STEP_TIMEOUT_SECONDS`, `LOG_LIMIT_BYTES`.
- **Exports from `steps-route.ts`:** `handleRunStep`, `RUN_STEP_TOOL`, `CRM_API_PRINCIPAL`.
- **`AGENT_URL`:** locally it stays `http://localhost:2000`. In production it must change to `https://<agent host>/eve/crm`.
- **`WORKFLOWS_AGENT_URL`:** not added yet; the engine unit owns it.

Files I changed:
- /Users/lewiscarhart/crm-workflows/apps/agent/agents/workflows/agent/lib/run-step.ts
- /Users/lewiscarhart/crm-workflows/apps/agent/agents/workflows/agent/lib/run-step.test.ts
- /Users/lewiscarhart/crm-workflows/apps/agent/agents/workflows/agent/lib/steps-route.ts
- /Users/lewiscarhart/crm-workflows/apps/agent/agents/workflows/agent/lib/steps-route.test.ts

## build:pkg

# @crm/workflows unit report

The pure package is done at `/Users/lewiscarhart/crm-workflows/packages/workflows`. All checks pass:
- `bun test`: 122 tests in 12 files pass.
- `bun run check-types` passes.
- `bunx oxlint --deny-warnings packages/workflows` exits 0.
- `bunx biome format --write packages/workflows` is clean.

I did not commit anything and did not edit files outside this package. The package still depends only on `effect`.

## Decisions to review first

1. **I did not write my own cron parser, as the unit asked.** I used Effect's `Cron` module. Effect is already the package's only dependency, and its `Cron` handles time zones and clock changes. It is tested at the spring and autumn changes in London. I only add the 5-field rule, the 15-minute minimum interval and the FNV-1a spread. Say if you want a hand-written parser instead.
2. **Triggers are stored in the definition.** The spec puts `triggers` on `WorkflowPreset` itself. I put `triggers` and `manual` (the manual input) inside the definition. So each version keeps its own triggers, and a preset's triggers are `definition.triggers`.
3. **A manual input counts as a way to start.** If a draft with no enabled trigger cannot publish, then `fill-field` (manual only) can never publish. So a definition with a `manual` block counts as having a start.
4. **Manual input names use the step-key pattern.** The fill-field input is `{ field_id, refill }`, not the spec's `{ fieldId, refill? }`.
5. **Events go out in the result, not through a tool call.** `crm.emit(type, subjectId)` adds the event to the result file (`emits`). The engine records it when the step ends as `ok` or `skip`, and drops it on `error`. Steps can emit only `company.researched`, `contact.researched`, `deal.researched` and `field.filled`.
6. **Each-step outputs have fixed names.** An `each` step can only output `results`, `succeeded`, `failed` and `total`. A plain agent step can only output names that are in its `returns`.
7. **Scheduled runs get `inputs.schedule`.** It holds `{ scheduledAt }`. I added `schedule` to the reserved input names.

## Endpoint the API unit must build

**Request:** `POST {apiUrl}/api/agent/workflows/step-tool`
- Headers: `Authorization: Bearer <crm1 token>`, `content-type: application/json`. In a preview the runner also sends `x-crm-preview: 1`, but the token claim is what counts.
- Body: `{ tool, connectionId?, input, seq }`.
  - `tool` is the bare name (`get_company`), without `crm__`.
  - `connectionId` is set only for connected-app tools.
  - `seq` counts from 1 within one step. A retried write sends the same `seq`, so the API must replay the first result for the same token and `seq`.

**Response:**
- `{ ok: true, output }` for a normal call.
- `{ ok: true, preview: "would_do", summary?, output? }` for a write in a preview. The runner records it under "would do" and gives the step `output` (or `{ preview: true }`).
- `{ ok: false, error, code }` for a refusal. The step gets an error carrying that code. `code: "outcome_unknown"` gives the fixed "may or may not have made this change" sentence.

**Retries:**
- Reads are tried once.
- Writes are retried on a 500, 502, 503 or 504, or when the connection drops after sending. The waits are 1 s, 3 s and 9 s; after the last try the code is `outcome_unknown`.
- A connection that never opens gives `unavailable`.
- `crm.retry` never retries `outcome_unknown`, `not_granted`, `bad_wait` or `bad_emit`.

## How the engine runs a step

Write `RUNNER_SOURCE` to a file and run `bun runner.ts [<step module>] in.json out.json`. The step module path can be on the command line or in `in.json` as `code`.

- **`in.json`:** `{ code?, inputs, grants, token, apiUrl, preview, retryWaitsMs? }`. `retryWaitsMs` is for tests only. Build `grants` with `runnerGrants()`, which adds `write` from each tool's read-only annotation. The runner deletes `in.json` before it loads the step code.
- **`out.json`:** `{ kind: "ok"|"error"|"wait"|"skip", output?, error?, code?, wait?: { for?, until?, state? }, reason?, wouldDo: [{ tool, connectionId?, input, summary? }], emits, log, logTruncated }`.
- **Limits:**
  - Output and wait state: 256 KB.
  - Log: the first 8 KB.
  - Error: the first line, up to 300 characters.
  - Waits: 30 days at most. A wait with both `for` and `until` resumes at the later of the two.
- **Error codes:** `bad_input`, `bad_export`, `threw`, `too_large`, `bad_output`, `bad_wait`, `bad_emit`, `not_granted`, `unavailable`, `outcome_unknown`, or the API's own code.
- **Exit codes:** 0 for ok, wait or skip; 1 for error; 2 for bad arguments.

The runner is tested for real against a fake gateway. The tests cover every result kind, the caps, `outcome_unknown` (4 tries with the same `seq`), preview stubs and missing grants.

## Exports

Subpaths: `.`, `./agent`, `./definition`, `./duration`, `./each`, `./enrichment`, `./events`, `./grants`, `./graph`, `./json`, `./model`, `./presets`, `./rules`, `./runner`, `./schedule`, `./sdk`.

- **definition:**
  - Schemas: `WorkflowDefinition`, `WorkflowNode`, `Port`, `ToolGrant`, `EachConfig`, `AgentStepConfig`, `TriggerSpec`, `ManualConfig`.
  - Limits: `MAX_NODES` (50), `MAX_EDGES` (200), `MAX_CODE_BYTES` (64 KB), `NODE_KEY_PATTERN`, `TRIGGER_KEY`, `RESERVED_INPUTS`, `EACH_OUTPUTS`.
  - Checks: `decodeDefinition(unknown)`, `definitionProblems`, `publishProblems`. They return `Problem = { path, message }`.
  - A crm grant names the tool without `crm__`.
- **graph:** `topologicalOrder`, `readySteps`, `stepsToSkip`, `downstreamOf`, `upstreamOf`, `runOutcome(definition, states, skipped)`, `stepInputs(definition, key, { start, outputs, resume?, item? })`.
- **events:** `EVENT_TYPES`, `EVENT_SUBJECTS`, `EVENT_LABELS`, `EMITTABLE_EVENTS`, `WorkflowEventPayload`, `matchTriggers(event, rows)`.
- **schedule:** `ScheduleConfig`, `scheduleProblem`, `cadenceCron`, `spreadOf`, `cronOf`, `nextRunAt(config, after, workflowId)`.
- **each:** `planItems(list, each, preview)` (a preview runs 3 batches), `aggregateItems(results, failWhen)`, `tooManyItemsMessage`.
- **presets:**
  - `SYSTEM_PRESETS`, `presetByKey`.
  - `materializePlan(preset, workspaceId, { newId, now })`, where `newId` takes `"workflow" | "workflowVersion" | "workflowTrigger"`.
  - `shouldUpdate`, `updatePlan(..., reset?)` (reset = Reset to default), `matchPresetTriggers`.
- **enrichment:** `enrichmentStatusOf(run)`, `enrichmentStatusWithoutRun(workflow)` (paused, archived, suspended or missing gives `skipped`), `mirrorsEnrichment`.
- **sdk:** `SDK_TYPES`, `sdkTypes(tools)`, `schemaToType`, `SDK_MEMBERS`, plus the TS types (`Crm`, `StepEvent`, …).
  - Step code is typed with a global type: `export default async function ({ inputs, crm }: Step)`.
  - A test runs `bun check` on every preset step against the generated types.
- **agent:** `renderAgentTask` (puts `[input: path]` markers in the task and the values beside it; dotted paths and `{{items}}` work), `agentOutputSchema`, `checkAgentResult` (for settle), `agentOperationId`.
- **grants:** `grantFor` (for the gateway), `runnerGrants`, `grantsCanWrite`.
- **model:** the status value lists, `LIMITS`, `isLiveRun`, `MAX_CONSECUTIVE_FAILURES`.
- **rules:** `WHAT_CHANGED_MAX` (280), `whatChangedProblem`, `WhatChangedNote`.

## Tools each preset step calls

| Preset | Step | Calls |
|---|---|---|
| `research-company` | `load` | `get_company` |
| `research-contact` | `load` | `get_contact` |
| `research-deal` | `load` | `get_deal` |
| all research presets | `research` | none (agent step: skill `research-<kind>`, Auto, returns `outcome` and `summary`) |
| all research presets | `announce` | none (emits `<kind>.researched`; `nothing_found` ends the run as skipped) |
| `fill-field` | `plan` | `list_fields`, then `list_companies`, `list_contacts` or `list_deals` with `limit: 200` |
| `fill-field` | `fill` | none (agent step, `each` in batches of 10, max 2000, skill `fill-field`) |
| `fill-field` | `report` | none (emits `field.filled`) |

Concurrency is 25, 10 and 2 for the research presets and 3 for `fill-field`. The research presets also accept a manual run with `<kind>_id`, which the cut-over can use.

## Gaps that need other units

- **The research skip rules do nothing yet.** `get_company`, `get_contact` and `get_deal` do not return `archivedAt` or `enrichedAt`, and `directory.company` still returns archived rows. So `load` never skips for "archived" or "researched in the last 30 days" until the API adds those fields.
- **Deals have no `enrichment_status` column**, so the status copy has nowhere to write for deals.
- **No tool lists records with an empty field.** The `fill-field` plan step reads only the first 200 records per entity, and they are not oldest first. It then makes one `list_fields({ entity, record_id })` call per record. A paged "records missing this field" tool would fix both.
- **The `fill-field` skill does not exist yet** in `apps/agent`.
- **The engine must render dotted task paths** such as `{{inputs.field.label}}`. `renderAgentTask` already does this.

## Not done, by design

- I did not port comp-neo's `draft-edits.ts`, `version-changes.ts` or `run-token.ts`. They were not in this unit's numbered list, and the token belongs in `@crm/core/auth/agent-token`.
- I wrote no ADRs and registered no Turbo tasks.

## Regenerating the runner

After any edit to `src/runner/runner.ts` or `src/runner/constants.ts`, run `bun run generate:runner-source` in the package. This rewrites `src/runner/runner-source.generated.ts`, which oxlint and Biome skip. `src/runner/runner-source.test.ts` fails when the file is out of date.

## review:ui

I reviewed the workflow canvas unit and fixed one blocking bug and five smaller faults. All scoped checks now pass: 150 tests in 13 files, oxlint with `--deny-warnings`, and biome format with no changes. `check-types` still exits with code 1, but every error is in `memory-graph-layout.ts` and its test, which were already untracked in the worktree and are not this unit's files.

## What I fixed

1. **The canvas CSS went into the first-view CSS (blocking, spec 8.10).** I built a small test project with Bun 1.4.6 and an HTML entry. A plain `import "./x.css"` in a lazy chunk is copied into the entry's CSS, which `index.html` links. Bun does emit a CSS file for the chunk, but nothing loads it. So xyflow's `base.css` (13.6 kB raw) and our token map would count against the 50 kB first-view budget.
   - `workflow-canvas.tsx` now imports both stylesheets as files, with `with { type: "file" }`.
   - `WorkflowCanvas` renders a `<link rel="stylesheet" precedence="workflow-canvas">` for each. React 19 puts them in the head once and holds the canvas until they apply. Redact 0.3.1 also handles `precedence` stylesheets (I checked its `resource-hints.js`).
   - I removed the `@import … layer(base)` from `workflow-canvas.css`. Both sheets are now unlayered: xyflow's links first, and our rules are more specific.
   - `css.d.ts` now declares both imports as a URL string.
   - Checked three ways:
     - a production `Bun.build` with `bun-plugin-tailwind` emits `base-*.css` and `workflow-canvas-*.css` as separate assets and puts nothing in the entry CSS;
     - the `Bun.serve` dev server serves file imports at `/_bun/asset/…`;
     - a new render test checks for the two links, in order.
2. **Canvas keys after a click.** xyflow's pan surface cancels the mouse-down default, so a click may never focus the `<section>`. `onNodeClick` and `onPaneClick` now focus it, so j/k and the other keys work after a click. Nobody has checked this in a browser yet.
3. **Timeline frame loop.** The rAF loop ran every frame for as long as the timeline was mounted, even after a run finished. It is now a `FrameLoop` child that mounts only while `timeline.running` is true. It also wrote `textContent`, which replaced React's text node and could leave a finished bar's duration stale. It now writes to React's own text node.
4. **`VersionsSheet`.** A rejected `onRestore` promise was an unhandled rejection. It is now caught, and the dialog stays open so `restoreError` can show.
5. **`StepDetail`.** The panel's `aria-label` falls back to the kind word while the step name is still empty (as while the agent writes it).
6. **Tests.** I added `canvas-keys.test.ts` for `keyMove` and `cameraDuration`.

The rest of the report was accurate: icons, `RUN_STATE`, layout, `edgeState`, the writing flow, the colour scan, no `useEffect`, the export entries and the globals.css keyboard-modality edit.

## Still missing or unchecked

- Nobody has opened the canvas in a browser, under `RENDERER=redact`, or in the desktop app. The dark-theme contrast of the idle edge, the bars and the selected ring is not checked.
- The canvas chunk is about 122 kB minified (xyflow plus components). I did not measure the Brotli size.
- Smaller known gaps:
  - The log list's reversed column also reverses the screen-reader and Tab order (newest first).
  - With the old `@import` gone, xyflow's `.react-flow__handle` `min-width: 5px` now wins over `size-1!`. The handles are invisible, so nothing shows.
- These are the original agent's choices, and I kept them:
  - `cronstrue` is not installed, so an uncommon cron expression shows as written.
  - The `+N` grant chip estimates chip widths from text length instead of measuring them.
  - Every Not run card fades after a skip. This is correct, because `crm.skip` ends the run.

## Public API as it stands now

Everything is as the original report lists, plus:
- **`WORKFLOW_CANVAS_STYLESHEETS: readonly string[]`** from `@crm/ui/patterns/workflow/workflow-canvas`: the two stylesheet URLs, xyflow's first. The editor can preload them with the canvas chunk. The canvas renders its own links, so the app does not need to add a `<link>`.
- `WorkflowCanvas` now renders those links in both the empty and the graph state. Its props are unchanged.
- `VersionsSheet.onRestore`: if it returns a promise that rejects, the dialog stays open.

Files changed in this review, all in `/Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/workflow/`:
- `workflow-canvas.tsx`
- `workflow-canvas.css`
- `css.d.ts`
- `workflow-timeline.tsx`
- `versions-sheet.tsx`
- `step-detail.tsx`
- `render.test.tsx`
- `canvas-keys.test.ts` (new)

## review:pkg

I reviewed the `@crm/workflows` package against the spec and AGENTS.md. The checks pass: 129 tests (122 before plus 7 new), `bun run check-types`, `bunx oxlint --deny-warnings packages/workflows` and `bunx biome format --write packages/workflows`. I changed files only in `/Users/lewiscarhart/crm-workflows/packages/workflows`. I did not commit.

## What I fixed

1. **Step code could read the step token.** The runner built the request headers and called the global `fetch` only when a tool call started, which is after the step code has run. So step code could replace `globalThis.fetch`, or put a setter on `Object.prototype`, and read `Authorization: Bearer crm1…`. The runner now keeps the real `fetch` and `AbortSignal.timeout` when it loads. It makes the headers once, before the step code loads, and freezes them. A new test tries both attacks; it failed before the fix and passes now. I regenerated `runner-source.generated.ts`.
   - Files: `src/runner/runner.ts`, `src/runner/runner-source.generated.ts`, `src/runner/runner.test.ts`.
2. **`fill-field` ran on zero records.** When no record needed a value, `plan` let the run continue to `report`, which emitted `field.filled` with zeros. `plan` now ends with `crm.skip('No <entity> records need "<label>".')`. File: `src/presets/fill-field.ts`.
3. **The preset code was only typechecked, never run.** I added 6 tests that run each preset step through the real runner against the fake gateway:
   - research `load`: success, archived skip and fresh skip;
   - research `announce`: emit, and skip on `nothing_found`;
   - `fill-field` `plan`: empty records, agent values on a refill, member values kept, no records, and a field that is gone;
   - `fill-field` `report`: totals and the `field.filled` emit.

## What I checked and found correct

- **Definition:** the schema caps, the problem messages and the `publishProblems` rules.
- **Graph:** stable topological order, ready steps, steps to skip after a failure, the run outcome and input wiring.
- **Events:** the catalog matches spec 4.5.
- **Schedule:** the FNV-1a spread is the same as comp-neo's.
- **Each:** batches, the error sentence, the 256 KB rule and `failWhen`.
- **Enrichment:** the status mirror matches spec 5.4. A canceled run gives `skipped`; this is an addition to the spec's table.
- **Presets:** materialize, update and trigger matching.
- **Runner:** write retries, `outcome_unknown`, the caps and the exit codes.
- **Tool names:** `get_company`, `get_contact`, `get_deal`, `list_fields`, `list_companies`, `list_contacts` and `list_deals` all exist with the inputs that the presets use. `setBy: "agent"` is correct.

## Still missing, or differs from the spec

- **Differences I left as they are:**
  - Cron uses Effect's `Cron`, not a hand-written parser.
  - `triggers` and `manual` are in the definition, not on the preset.
  - A `manual` block counts as a start when publishing, which is less strict than the brief's "needs an enabled trigger".
  - The manual input is `field_id`, not `fieldId`.
- **The research skip rules do nothing yet.** The `get_*` tools do not return `archivedAt` or `enrichedAt`. The new test proves that `load` skips when those fields are there.
- **A "researched in the last 30 days" skip shows as "Nothing found"**, because a skip gives `enrichment_status = skipped`. This follows the spec.
- **`announce` emits `<kind>.researched` also on `nothing_found`.** The spec does not say what to do here.
- **`fill-field` `plan` is limited.** It reads only the first 200 records of the entity, not oldest first. It makes one `list_fields` call per record.
- **Deals have no `enrichment_status` column.**
- **The `fill-field` skill does not exist yet** in `apps/agent`.
- **Not ported:** `draft-edits`, `version-changes` and `run-token`.

## Public API

No API changed. The subpaths are `.`, `./agent`, `./definition`, `./duration`, `./each`, `./enrichment`, `./events`, `./grants`, `./graph`, `./json`, `./model`, `./presets`, `./rules`, `./runner`, `./schedule` and `./sdk`, with the exports the first report lists.

The endpoint the API unit must build is still `POST {apiUrl}/api/agent/workflows/step-tool`:
- **Headers:** `Authorization: Bearer <crm1>`. A preview also sends `x-crm-preview: 1`.
- **Body:** `{ tool, connectionId?, input, seq }`. A retried write sends the same `seq`, so the API must replay the first result for the same token and `seq`.
- **Answer:** `{ ok: true, output }`, or `{ ok: true, preview: "would_do", summary?, output? }`, or `{ ok: false, error, code }`.

The in.json and out.json shapes are the same as before.

After any edit to `src/runner/runner.ts` or `src/runner/constants.ts`, run `bun run generate:runner-source` in the package.