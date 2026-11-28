

## fix:core-db

Finding 1 (the `db` migration ref did not move past the workflow migrations): fixed. I did not commit it.

- **Change:** I ran `prisma migration ref set db 769ffaf14254ee0c83343cc513c9bef37023564e6b1315c37b3ff2870fdea295` in `packages/core`. The ref now names the same hash as the end of `20261128T1942_workflow_chat` and as the `storageHash` in `contract.json`.
- **Verification:** I ran `prisma migration plan` with no `--from`. It reported "No changes detected" from 769ffaf1… to 769ffaf1…, and it wrote no new migration folder. Before the fix, the same command started from 58615015… and wrote a second branch that re-creates the workflow tables.
- **No test:** this is migration metadata, so there is no unit test for it. The no-changes plan above is the check.
- **Shared dev database:** it is still at 58615015…, so run `bun run db:migrate` (or `turbo dev`) to apply the two workflow migrations to it. The ref now names the end of the graph, not the state of that database. Earlier migration commits in the repo do the same.
- **Commit:** when you commit `refs/db.json`, also commit the untracked migration folders and their two snapshot folders.

Files changed:
- `/Users/lewiscarhart/crm-workflows/packages/core/migrations/app/refs/db.json`

## fix:docs

Fixed: the spec's "Open gaps" bullet is rewritten so it matches the code on the branch. No test applies, because the change is to Markdown only. Biome ignores `.scratch`, so I ran no other checks on it. I changed no files outside the docs area.

**What I changed in `.scratch/workflows/spec.md` ("As built")**
- **Intro line:** it now names `wave-3-reports.md` with the wave 1 and wave 2 reports.
- **New "Built in wave 3" bullet:** it replaces the three wrong claims. It lists:
  - the `fill-field` skill
  - the `archivedAt` and `enrichedAt` fields on the `get_*` tools, so the research `load` skip rules now work
  - the web Workflows list, `/workflows/new` (⌥⇧W), the editor at `/workflows/$workflowId`, the Fill the rest UI and the Workflow runs dialog
  - ADR 0038, which now describes an editor that exists
- **Open gaps, rewritten from the wave-3 reports.** I checked these in the code where I could:
  - Preset versions are still 1 in `research.ts` and `fill-field.ts`. They must go up before any environment provisions them.
  - Open transcript is not connected. `StepDetail` has an `onOpenTranscript` prop, but the editor does not pass it.
  - There are no Playwright tests for the end-to-end cases in section 11.
  - The publish dialog can go stale, because `PublishWorkflow` is still `{ note }` only.
  - Nothing tells the publisher when a workflow is suspended. The editor header shows the reason in a tooltip, and the list shows only the status word.
  - Fill the rest reads only the first 200 records per entity, so the estimate and the run differ above 200. It also calls `list_fields` once per record, so a large workspace can reach the step's 5-minute limit.
  - Two lists do not sync: the Workflow runs dialog, and the column header's runs and batches shapes, which have no time limit.
  - Smaller items:
    - Links to the editor use `workflowHref`, not typed routes.
    - The workflow chat does not send file attachments.
    - "Fill again with the new brief" uses the field's `updated_at`, so any edit to the field counts.
  - Nothing has run against a real eve session, sandbox or connected app. Named mounts on Vercel, dark theme, `RENDERER=redact` and the desktop app are not checked in the editor.
  - The React DOM build is over the 150 kB cold-entry budget. This comes from the wave-3 report; I did not run the build again.

Files changed:
- /Users/lewiscarhart/crm-workflows/.scratch/workflows/spec.md

## fix:workflows-pkg

**Finding: Fill the rest "Not found" group is always empty.** Fixed.

Each fill batch now returns a list of the record IDs that had no answer, and the editor's "Not found" group reads that list. Scoped tests pass: `bun test packages/workflows` plus `editor-model.test.ts` (154), and the API and agent workflow tests (210). Type checks pass in `packages/workflows` and `apps/agent`. Biome found nothing to fix. Nothing is committed.

**What changed:**
- **New return type.** I added `"list"` (a list of text values) to the types an agent step can return. Its output schema is an array of strings, and `checkAgentResult` accepts only an array of strings. The workflow writer agent's tool picks up the new type by itself.
- **Fill step.** The `fill` step now returns `not_found` (type `list`) beside `filled` and `unanswered`, and its task asks for the IDs. I raised the preset version from 1 to 2, so workflows that nobody changed move to the new step.
- **Tests.** One test checks the `list` schema and check: accepts arrays, rejects a plain string and an array of numbers. Another checks that the fill step returns `not_found` as a `list`.

**Small edits in other areas:**
- `apps/agent/agents/crm/agent/skills/fill-field.md`: the skill now tells the agent to report `not_found` (an empty list when every record got a value).
- `apps/agent/agents/workflows/agent/instructions.md`: one line now lists the `list` type.
- `apps/web/src/components/workflows/editor-model.ts`: the editor reads the `not_found` key, not `notFound`. The test in `editor-model.test.ts` now uses the real batch output shape.

**Two failures in the web app, not from my change:**
- `apps/web` type check fails at `editor-model.test.ts:68` (`runNowBlock` with `definition`).
- Oxlint fails at `editor-model.ts:120` (`manualInput`, the anti-slop rule).

Both lines are away from my edits (around line 321 and line 222). They look like another fixer's concurrent work or were already there, so I left them alone.

Files changed:
- /Users/lewiscarhart/crm-workflows/packages/workflows/src/definition.ts
- /Users/lewiscarhart/crm-workflows/packages/workflows/src/agent.ts
- /Users/lewiscarhart/crm-workflows/packages/workflows/src/agent.test.ts
- /Users/lewiscarhart/crm-workflows/packages/workflows/src/presets/fill-field.ts
- /Users/lewiscarhart/crm-workflows/packages/workflows/src/presets.test.ts
- /Users/lewiscarhart/crm-workflows/apps/agent/agents/crm/agent/skills/fill-field.md
- /Users/lewiscarhart/crm-workflows/apps/agent/agents/workflows/agent/instructions.md
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/editor-model.ts
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/editor-model.test.ts

## fix:ui-patterns

All five findings are fixed. In `packages/ui`, the 163 workflow pattern tests pass, and Oxlint and Biome are clean on every changed file. `check-types` still fails in both packages, but only on files I did not touch:
- `packages/ui`: the ignored `memory-graph-layout*` files.
- `apps/web`: `src/components/workflows/editor-model.test.ts:68`, where `definition` is not a known property in `runNowBlock`'s argument type. That file belongs to another area.

1. **Canvas onKeyDown swallows Enter on its own zoom buttons: fixed.** I added an exported `leavesKeyToTarget(target, frame)` function and a `KeyTarget` type in `workflow-canvas.tsx`. `onKeyDown` now returns early when the key comes from a field, button, link, `[role='button']` or editable element inside the frame. Keys on the frame itself or on a node still go to the canvas. The tests are in `canvas-keys.test.ts`.

2. **Duplicate React keys in the publish summary and preview card: fixed.** The new `list-keys.ts` keys each row by its text. A repeat gets `text#2`, `text#3`, and so on, so each key stays with its row. I used this because the lint rule `react(no-array-index-key)` rejects index-based keys. `publish-dialog.tsx` uses it for the summary lines and the blockers. `preview-card.tsx` uses it for the steps and the "would do" lines. The tests are in `list-keys.test.ts`. I tested the helper and not React's warning, because server rendering does not warn about duplicate keys.

3. **First steps of a new workflow do not ease in: fixed.** The exported `initialShown(view)` function now counts every step as already shown except steps the agent is still adding (writing phase `adding`). The first streamed step of an empty workflow now eases in, and saved steps do not ease in again. One side effect: if the canvas remounts while a step is being added (the `with-detail`/`alone` switch), that step eases in again. The tests are in `canvas-keys.test.ts`.

4. **Zoom tools have no `HotkeyTooltip` behaviour: fixed.** I replaced the `zoomHints` prop with `zoomHotkeys`, which takes the key caps and the `aria-keyshortcuts` value for each tool. `ZoomButton` now sets `aria-keyshortcuts` and uses the `keys` tooltip style with the label and key caps, as `HotkeyTooltip` does. This needed a small change outside my area in `apps/web/src/components/workflows/editor-page.tsx`: I removed `ZoomKeys`, `ZOOM_HINTS` and the `Kbd` import, and added `zoomHotkey` and `zoomHotkeys()` built from `shortcutKeys` and `ariaKeyShortcuts`. That file now passes `zoomHotkeys={zoomHotkeys()}`.

5. **Log line chevron animates on keyboard toggle and under reduced motion: fixed.** In `workflow-logs.tsx`, each log line's chevron now has `data-slot="workflow-log-chevron"`, and both it and the dock chevron have `motion-reduce:transition-none`. In `packages/ui/src/styles/globals.css`, I added the new slot to the keyboard snap rule and updated the comment. There is no test, because this is CSS only.

Files changed:
- /Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/workflow/workflow-canvas.tsx
- /Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/workflow/canvas-keys.test.ts
- /Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/workflow/publish-dialog.tsx
- /Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/workflow/preview-card.tsx
- /Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/workflow/list-keys.ts (new)
- /Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/workflow/list-keys.test.ts (new)
- /Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/workflow/workflow-logs.tsx
- /Users/lewiscarhart/crm-workflows/packages/ui/src/styles/globals.css
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/editor-page.tsx (outside my area)

## fix:agent

I fixed both findings. Each one has a test that fails without the fix. Scoped checks pass: the agent and API tests, `check-types` in apps/agent and apps/api, and oxlint and biome on each changed file. I did not run the root `bun run check` or turbo, and I did not commit.

**Finding 1: preview runs write to memory. Fixed (preview runs only).**
- In `memory-provider.ts`, the memory capture hook now returns at once when the caller has origin `workflow` and permission mode `plan`. That is a workflow preview. Jev does not run, and nothing goes to `memory.remember`. Recall still runs, because it only reads.
- I did not change live workflow runs. They still capture, as research sessions did on main (the old `memory-provider.ts` captured for origin `research` too), and spec lines 143 and 649 keep that. So the ADR 0021 issue is still open for live runs: the engine's first message (the task plus the inputs as JSON) is saved as words the member said. Fixing it would mean marking engine-written messages in `turn-memory.ts`, and that is a decision for the spec.
- Test: `memory-provider.test.ts` now checks that a preview's agent step writes nothing and that a live run's step is still judged.

**Finding 2: code steps longer than about 300 s are cut and run twice. Fixed, with one deviation from spec 5.3.**
- eve cannot give one channel route a longer duration. All channel routes share one server function, and no repo config sets `maxDuration`. So I made the whole call finish inside the limit instead.
- The steps route now records when the request arrived and sends that time with the step as `receivedAt`. It replaces any value the caller sent.
- `run-step.ts` now sets the step's limit from a 290 s budget that starts when the request arrived (`CALL_BUDGET_MS`). The time the sandbox takes to start comes out of that budget. So does time held back for the kill grace and the cleanup after the step. The limit is never more than 300 s.
- If less than 10 s is left, the step code does not start. The failure reads as "nothing ran", so a retry is safe. The token file is still removed and the network is closed again.
- Timeout detection now uses this limit, so a step stopped at the limit is reported as `timedOut`.
- **Deviation:** a code step now gets about 275 s minus the sandbox's start-up time, not the spec's 5 minutes. To give steps the full 5 minutes, raise the function's maximum duration on Vercel (it is not set anywhere in the repo), then raise `CALL_BUDGET_MS` to match.
- **Change in another area (API):** in `workflow-step-client.ts`, `stepReplyOf` now treats a 504 as `broke`, not `unreachable`, so a step the platform cut off is not retried. Other 5xx answers are still retried.
- I did not handle a dropped connection after the request was sent: fetch cannot tell it apart from a connection that never opened.
- The API's timeout message still says "5-minute limit". That text is in the API area, and I did not change it.
- Tests: `run-step.test.ts` checks that the limit counts sandbox start-up, that nothing runs when the budget is spent, and the limit bounds. `steps-route.test.ts` checks that `receivedAt` is set and that a caller's value is replaced. The API test checks that a 504 is `broke`.

Files changed:
- /Users/lewiscarhart/crm-workflows/apps/agent/agents/crm/agent/lib/memory-provider.ts
- /Users/lewiscarhart/crm-workflows/apps/agent/agents/crm/agent/lib/memory-provider.test.ts
- /Users/lewiscarhart/crm-workflows/apps/agent/agents/workflows/agent/lib/run-step.ts
- /Users/lewiscarhart/crm-workflows/apps/agent/agents/workflows/agent/lib/run-step.test.ts
- /Users/lewiscarhart/crm-workflows/apps/agent/agents/workflows/agent/lib/steps-route.ts
- /Users/lewiscarhart/crm-workflows/apps/agent/agents/workflows/agent/lib/steps-route.test.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-step-client.ts (API area, the 504 change)
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-step-tool.test.ts (API area, one assertion)

## fix:web

Eight of the 12 findings are fixed. Two more are recorded as gaps in the spec's "As built", and two need changes in other areas. Scoped checks pass:
- `bun test`: 102 tests in apps/web and 179 in packages/ui.
- `check-types`: passes in apps/web. In packages/ui, the only errors are in the memory-graph-layout files I was told to ignore.
- `oxlint --deny-warnings` and `biome format` pass on every file I changed.

Nothing is committed, and nothing has been run in a browser.

**Per finding**

1. **Run now cannot ask for manual input: fixed.** `runNowBlock` no longer blocks a workflow that has manual input. When the workflow declares `manual.input`, Run now opens a new dialog built with TanStack Form. It checks each field, sends the input with the types the definition gives, and keeps the dialog open if the run fails. I replaced `needsInput` with `manualFields`, `manualDefaults`, `manualFieldError` and `manualInput`, and added tests for them.
2. **Open transcript for agent steps: not fixed.** No API route lets the browser read an agent step's eve session, so the fix needs API work. The gap is already listed under "Open gaps" in the spec's As built.
3. **"Fill again with the new brief" after any field edit: not fixed.** The fix needs a new column for when the brief changed. That means `contract.prisma`, a migration, the API's field store and the field shape, all outside the web area. The gap is already listed in As built ("Smaller items").
4. **No Playwright tests: not fixed.** The repo has no Playwright setup, and the suites need the full local stack to run. The gap is already listed in As built.
5. **Canvas loses focus on remount: fixed.** The canvas still remounts and refits when the detail opens or closes. Now the old canvas frame notes that it had focus, and the new frame takes it in the same commit, so j/k, Enter and Escape keep working. The logic is in the new `focus-handoff.ts`, with tests. Pan and zoom still reset on each refit, as before.
6. **Red Archive in the workflow list: fixed.** I removed the destructive tone from the bulk and row menus. I added a `separate` option to `RecordMenuItem` in `record-sheet.tsx` (a shared pattern), so Archive keeps its separator without the red. A new `no-colour.test.ts` now checks the apps/web workflow components too.
7. **No error boundary around secondary panels: fixed.** A new `PanelBoundary` wraps the canvas, the step detail and the Code tab. It shows the error with Try again, and the rest of the editor stays. I also changed `preloadable` (shared, in packages/ui) to forget a failed chunk load, so Try again loads it again. That change has a test.
8. **Versions sheet says "No versions yet" while loading: fixed.** `VersionsSheet` now takes `loading` and `loadError`. It shows placeholder rows while the list loads and the error message if it fails. There is no test for this; the sheet does not render in the server-side test setup.
9. **Fill the rest has no pending state: fixed.** A second press is ignored while the first is still running. The fill menu items are disabled while it runs, and the field row says "Checking how many to fill…".
10. **"Archive 1 workflows?": fixed.** When one row is selected, the dialog uses the workflow's name. Otherwise it uses a new `archiveTitle`, which gets singular and plural right. Tested.
11. **Orphan "Untitled workflow" drafts on retry: fixed.** The New workflow page now makes one id per visit with `newWorkflowId` and sends the same id on every try. A retry after the agent was down now reuses the existing draft. Tested.
12. **Run, step and item shapes grow without limit: not fixed.** The fix belongs in the API's `sync-proxy.ts` shapes (a time window, or a shape filtered to field fills). That is not web-area work. The gap is already listed in As built ("Lists that do not sync").

**Files changed**

New:
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/editor-run-input.tsx
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/panel-boundary.tsx
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/no-colour.test.ts
- /Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/workflow/focus-handoff.ts
- /Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/workflow/focus-handoff.test.ts

Modified in apps/web:
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/editor-model.ts
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/editor-model.test.ts
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/editor-header.tsx
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/editor-page.tsx
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/editor-detail.tsx
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/editor-sheets.tsx
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/list-table.tsx
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/workflows/new-workflow.tsx
- /Users/lewiscarhart/crm-workflows/apps/web/src/lib/workflow-list.ts
- /Users/lewiscarhart/crm-workflows/apps/web/src/lib/workflow-list.test.ts
- /Users/lewiscarhart/crm-workflows/apps/web/src/lib/synced-workflows.ts
- /Users/lewiscarhart/crm-workflows/apps/web/src/lib/synced-workflows.test.ts
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/fields/field-fill.tsx
- /Users/lewiscarhart/crm-workflows/apps/web/src/components/fields/fields-settings.tsx

Modified in packages/ui:
- /Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/workflow/workflow-canvas.tsx
- /Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/workflow/versions-sheet.tsx
- /Users/lewiscarhart/crm-workflows/packages/ui/src/patterns/record-sheet/record-sheet.tsx (shared pattern: adds the optional `separate` field)
- /Users/lewiscarhart/crm-workflows/packages/ui/src/lib/preloadable.ts (shared: forgets a failed load)
- /Users/lewiscarhart/crm-workflows/packages/ui/src/lib/preloadable.test.tsx

## fix:api

All 22 findings are fixed in apps/api, though three of them only fully close once the web or agent side sends a new value (findings 11, 22 and 12's `try_tool` message, noted below). Checks: `bun run check-types` passes in apps/api and packages/core, oxlint `--deny-warnings` and biome format are clean on all changed files, and `bun test src` in apps/api gives 450 pass and 1 fail. Nothing is committed.

**The one failing test is not from my changes.** It is the integration test "an each step plans its items once…". The `fill-field` preset in packages/workflows now requires a `not_found` list in each agent result (I did not change it), and the test's fake session result does not return one, so the run fails. Whoever owns packages/workflows needs to update that fake result.

### Per finding
1. **Busy runs pile up jobs** – fixed. A busy run now keeps one delayed retry job, guarded by a KV mark (`workflow:busy:<id>`). The worker no longer calls `moveToDelayed`, so a busy job completes. Test: "a busy run keeps one retry job".
2. **Event runs had no dedupe key** – fixed. Event runs get `<kind>:<id>` when `manual.dedupe` is set. The memory store applies the live dedupe index in `claimEvents`. `mirrorWithoutRun` leaves the status alone when a live run already holds the key. The cut-over skips records that have a live research run. Test added.
3 and 14. **Event loops** – fixed with new `emitRefusal`:
   - `*.researched` may come only from the `research-<kind>` system workflow, and `field.filled` only from `fill-field`.
   - A run started by an emitted event can never emit, so a chain is at most one step long.
   - A dropped emit adds a line to the step log. Test added.
4 and 18. **Records stuck pending** – fixed:
   - The cut-over reads pages of 500 by `(created_at, id)` and sets its mark only after the last page.
   - Dispatch writes statuses before it queues jobs, handles each record on its own, and uses `allSettled` for jobs.
   - A new reaper pass runs at most every 10 minutes. For an open record with no live research run, it copies the last run's status or starts a new run.
   - New store methods: `pendingRecords(limit, after)`, `staleRecords`, `hasLiveRun`. They are checked against the local Postgres in a new integration test.
5. **Settle before the session is stored** – fixed. When the step row is still starting, the settle is kept in KV. Once the step stores its session, the engine applies it. Test added.
6. **Dispatch throttle drops wakes** – fixed. `wake()` now uses `deduplication: { id: "dispatch", keepLastIfActive: true }`.
7. **Pass mark lapses during a round** – fixed. `renewPass` now runs before each `continueEach` call. No test.
8 and 19. **Preset update overwrites drafts / revision race** – fixed:
   - `applyPresetUpdate` takes the next revision under the row lock.
   - It keeps a draft that differs from the active version.
   - Each workflow's update has its own try/catch, and a failure leaves the preset mark unset so the next start retries.
   - At startup, provisioning and the cut-over now have separate try blocks. Test added.
9. **Compute budget not cumulative** – fixed. Each code step's total compute is kept in KV across `crm.wait` resumes, and every wait is at least 5 s (`MIN_WAIT_MS`). Test added.
10. **Cancel during finish keeps the slot** – fixed. After taking the hold, the engine reads the run again and releases the slot if the run is no longer live. Test added.
11. **Publish TOCTOU** – fixed in the API; the clients still have to send the value. `publish` takes an optional `draftVersion` (a hash of the draft) and refuses it if the draft changed. The detail and the agent's workflow read now return `draftVersion`. I added optional `draftVersion` fields to `WorkflowDetail` and `PublishWorkflow` in packages/core/src/api/index.ts (small edit outside my area). **To close the gap:** the web publish dialog and the agent's `publish_workflow` approval must send the `draftVersion` they showed. Until they do, a publish without it still goes through unchecked.
12. **Egress through read-only tools** – fixed. New `sendsOut` set: `read_web_page`, `lookup_company` and the paid enrichment tools. Previews answer these with a "would do" stub instead of running them, and `try_tool` returns `approval_required`. Tests added.
13. **Editor tokens not narrowed** – fixed. New `ProtectOptions.editor` and `agentTokenFits`: editor tokens reach only the editor routes, which now pass `{ editor: true }`. New test file `auth-token-fits.test.ts`.
15. **Preview loses the item count** – fixed. A preview of an `each` step writes to its log: "Preview: ran 3 of N batches. The real run would take … (M items)." `get_run` already shows step logs. Test added.
16. **Provision job never retried** – fixed:
   - The provision job now has 5 attempts with exponential backoff.
   - When dispatch finds a missing research preset, it queues provisioning (at most once a minute) and leaves the record `pending`.
   - When a research preset is created, every still-`pending` record of that kind with no research run gets researched.
   - The reconcile pass also asks for provisioning when the preset is missing. Test added.
17. **List cursor breaks on a deleted record** – fixed. `next` is now `<created_at to the µs>|<id>`, so a page still follows when that record is deleted. A plain record id is still accepted. The cursor is removed from tool answers. Checked against the local Postgres with a throwaway test (deleted afterwards), plus a unit test.
18. (fill estimate) **Fill with no brief** – fixed. `fillTarget` now refuses a field with no brief, so the estimate and the start both refuse. Test added.
20. **Editor chat dies after 30 idle days** – fixed. `readEvents` reports `ended` (a `session.ended` event, or `session_expired`/410). `chat` then starts a new session and moves the row with the new `replaceChatSession`. Test added. I did not change the agent's 30-day timeout.
21. **Agent sessions never ended** – fixed. `AgentSessions.end` is new. The reaper ends a session when it fails a step whose turn is still running or paused. Test added.
22. **`run_step` failure retried after the code ran** – fixed on the API side. `TOOL_FAILED` now counts as `broke` (never retried) unless the message contains `NOT_STARTED` (`"[step-not-started]"`). **The agent fixer still needs to do this:** in apps/agent/agents/workflows/agent/lib/run-step.ts, put that marker on errors thrown before the step code starts, and catch errors after `sandbox.run` (including `removePath` in `finally`). Until then, sandbox-creation failures are no longer retried. Test added.

### Files changed
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-engine.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-engine.test.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-engine.integration.test.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-store.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-store-memory.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-store-pg.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-bullmq.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/WorkflowEngine.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-sessions.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/Auth.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/auth-token-fits.test.ts (new)
- /Users/lewiscarhart/crm-workflows/apps/api/src/http/workflow-routes.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-tools.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-tools.test.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-step-tool.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-step-tool.test.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-step-client.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/Fields.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/http/routes.test.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/crm-directory.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/crm-tools.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/crm-tools.test.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-draft.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/Workflows.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflows.test.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-editor-agent.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-admin-store.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-admin-store-memory.ts
- /Users/lewiscarhart/crm-workflows/apps/api/src/services/workflow-admin-store-pg.ts
- /Users/lewiscarhart/crm-workflows/packages/core/src/api/index.ts (outside my area: optional `draftVersion` on `WorkflowDetail` and `PublishWorkflow`)

## smoke

Stopped at step 1. One engine integration test fails because its fixture is stale. Steps 2 and 3 did not run, and I started no processes, so there was nothing to kill.

**Setup (isolated only)**
- The database `crm_workflows_engine_test` on localhost:55432 already existed. I ran `bun run db:migrate` in `packages/core` with `DATABASE_URL` pointed at it. Output: `✔ Already up to date … marker 769ffaf1…`.
- My run did not change `packages/core/migrations/app/refs/db.json`. I compared it with a copy taken before the run and it matched. Before my run it was already modified against git (`58615015…` → `769ffaf1…`), which matches the branch's new migrations, so I left it as I found it.
- I did not touch the `crm` database or Redis db 0.

**Step 1: integration tests**

Command, run from `/Users/lewiscarhart/crm-workflows/apps/api`:
```
WORKFLOW_TEST_DATABASE_URL=postgresql://postgres:***@localhost:55432/crm_workflows_engine_test \
WORKFLOW_TEST_REDIS_URL=redis://localhost:56379/1 \
bun test src/services/workflow-engine.integration.test.ts src/services/workflow-admin-store.integration.test.ts
```
Result: `9 pass, 1 fail`. The failing test is "the engine on Postgres and Redis > an each step plans its items once, runs them in slots and aggregates them". It expected `"succeeded"` and got `"failed"` at line 279.

**Cause.** I found it by running a temporary debug copy of the test, which I then deleted. The run error was:
```
Fill the field: 3 of 3 items failed: The agent's result has no list "not_found".
```
The `fill-field` preset's agent step now returns a third field, `not_found` (type `list`), in `packages/workflows/src/presets/fill-field.ts` at lines 183–187. The test's fake session result in `workflow-engine.integration.test.ts` at line 238 was not updated:
```ts
sessionResult = { filled: 8, unanswered: 2 };
```
The engine correctly rejects each batch result because the field is missing.

**Check of the cause.** I ran a temporary copy of the engine suite with that line changed to `{ filled: 8, unanswered: 2, not_found: [] }`. Result: `8 pass, 0 fail`. I deleted the copy afterwards and no worktree file changed.

The engine and admin store work against real Postgres 17 and Redis db 1. The fix is only in the test: add `not_found: []` to `sessionResult` at line 238. The stricter check in `fill-field` is correct; the test fixture is what's out of date. The test at line 288 sets `{ filled: 1, unanswered: 0 }` and should get the same change for consistency, though it still passes because it cancels the run before results are checked. After that fix, steps 2 and 3 can run.

**Not run**
- Step 2 (eve dev for the workflows agent and a POST to its steps route).
- Step 3 (the API on 3901 and a live research run).

Not checked yet, so both need confirming when step 2 runs:
- `apps/agent/.env.example` says the workflows agent runs code steps in Vercel Sandbox, also under `eve dev`. That needs `eve link`, or `VERCEL_TOKEN`, `VERCEL_TEAM_ID` and `VERCEL_PROJECT_ID`.
- Docker containers named `eve-sbx-*` are present on this machine, so eve may have a local Docker sandbox option.