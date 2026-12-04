# Browser evidence: capture, attach, repeat

Status: built (2026-12). Decision record: `docs/adr/0058-evidence-captures-and-browser-sign-ins.md`.

## 1. Goal

A member says "go to Google Workspace and get a list of users". Comp AI gets the list, saves an
audit-grade capture as evidence for the right control, offers to collect it again on the evidence
item's schedule, and asks the member to sign in again only when a sign-in expires.

## 2. Decisions so far

- Scheduled runs may use a session stored on the server (a **browser sign-in**), so they don't
  need the desktop app open. (User, 2026-12-03.)
- Attaching a capture as proof follows the chat's permission mode: Manual asks, Auto and Bypass
  attach, Plan refuses. This is `callDecision` for a change call; no new rule. (User, 2026-12-03.)
- Workflow runs attach without asking: the publisher approved the workflow.

## 3. Evidence-shaped requests (agent behaviour)

Add to `apps/agent/agents/comp/agent/instructions.md`:

1. A request to visit or read a system about a control topic (users, admins, MFA, SSO, backups,
   logging, encryption, access reviews, vendors) is evidence work, even when the member doesn't
   say "evidence".
2. Find the evidence item first: the workspace's open items for the matching controls, preferring
   `none`, `expired`, then `due_soon`. The agent picks the best match itself, even when several
   fit, and names it; it doesn't ask. None: keep the capture in the chat and say so in one line.
3. Use the strongest source: a connection's tools (a system export), then an export file, then a
   full-page capture. A capture backs up an API read.
4. Make it complete: for a list longer than the screen, show the most rows, then capture, scroll
   and capture again to the last row, attaching every capture; record the count. Never stop to
   ask how to capture.
5. Reply in one line: what was saved, the count, the control, the UTC time.
6. After a capture for an item with a recurring `frequency` that no workflow covers, ask once
   with `ask_question`: "This evidence is due every quarter. Collect it automatically?" The
   cadence comes from `frequency`.

Evals beside `browser-sign-up.eval.ts`: "get a list of users", "check MFA is on", an ambiguous
request with two matching items, and a request with a Google Workspace connection (uses the API).

## 4. Capture pipeline

- **Step.** `capture` joins `BROWSER_ACTIONS` (`@comp/core/browser-steps`) as a reading step:
  `capture ['full']` or `capture ['viewport']`, optional `['--evidence', 'evd_…']`. It never
  runs while the person has control.
- **Who captures.** The browser worker runs the step itself (`screenshot --full` to a private
  path, then the address, title, viewport, user agent and a SHA-256 of the page text from the
  browser). In the desktop app the page is the native tab, captured through its `webContents`
  debugger. Scheduled run: `BrowserRunner` in the API.
- **Upload.** The browser tool reads the file in the same call and sends it to
  `POST /api/agent/evidence/captures` with the chat's `comp1.` token, then deletes it. Body: the
  PNG (base64) and the facts. Only PNG, at most `CAPTURE_MAX_BYTES` (20 MB). The model sees only
  `Captured cap_… at HH:MM:SS UTC from <url>`.
- **What the API does.** SHA-256 of the original; server receive time; stores the original
  unchanged under `workspaces/<ws>/evidence/captures/<cap>/original.png`; renders a stamped copy
  (footer: UTC time, full URL, actor, "Comp AI agent" or the workflow run, capture id, original
  SHA-256) as `stamped.png` and hashes it; writes `manifest.json`; returns `cap_…`.
- **Manifest.** Capture id, workspace, evidence and control ids, actor (member, chat or run),
  requested and final URL, title, viewport, browser version, client and server times, both hashes,
  SHA-256 of the page text, the account identity read from the page (marked "read from page"),
  redactions (none).
- **Timestamp.** With `EVIDENCE_TSA_URL`, an RFC 3161 token over the manifest hash, stored as
  `timestamp.tsr`. Without it the manifest says `timestamp: none`.
- **Table.** `evidence_capture` (`cap_`): workspace, origin kind and id, actor, URLs, title,
  times, hashes, file keys, manifest, timestamp key. Not synced. `evidence_proof.capture_id`
  (nullable) links a proof to it.
- **Storage.** Private (`ComplianceFiles`), served after a membership check as `no-store`
  attachments. On S3 or R2, Object Lock on `workspaces/*/evidence/captures/`.
- **Proof sheet.** Shows the stamped copy, the facts, and **Verify** (recomputes both hashes and
  checks the timestamp token). An auditor export (zip) holds the files, the manifest, the token
  and a README with the verify commands.

## 5. Browser sign-ins (stored sessions)

- **Table.** `browser_signin` (`bsn_`): workspace, owner (member), label, sites (registrable
  domains), account identity seen at save, sealed state, `status` (`active`, `needs_login`,
  `paused`), last used, runs that use it. Never synced with its sealed column; the shape leaves it
  out.
- **Seal.** AES-256-GCM as `services/credentials.ts`, bound to `browser-signin:<ws>:<bsn>`. Only
  `BrowserRunner` opens it.
- **Save.** Owners and admins only. From the desktop Browser pane, **Save sign-in for workflows**:
  a consent dialog names the site and the account and recommends a read-only service account. The
  window asks `POST /api/browser-signins/codes` for a one-time `bsc_` code; main reads the
  partition's cookies for the site's domains (`session.cookies.get`) and posts them with the code
  to `POST /api/browser-signins`. Cookies never pass through the renderer or the agent.
- **Settings.** Workspace settings → Browser sign-ins: site, account, owner, status, last use,
  workflows using it, Delete. Removing the owner from the workspace pauses their sign-ins and
  opens a task for owners.
- **Rotation.** After each run the runner exports the cookies for the sign-in's domains and the
  API seals them back.

## 6. Scheduled captures

- **Offer.** The `ask_question` in 3.6. Yes creates a workflow with a schedule from the item's
  `frequency`, one `browser_capture` step from the chat's successful capture, and the sign-in
  (the agent asks the owner or admin to save one if none covers the site).
- **Step kind.** `browser_capture` (`@comp/workflows`): `{ signinId, recipe, evidenceId }`.
  Recipe: ordered `open` URLs (on the sign-in's sites), `scroll`, `wait`, `capture`; a ready
  check (expected text, account identity, tenant); the hosts the page loaded at save time. No
  clicks, no form entries, no script.
- **Runner.** The API runs the step, not eve (as a built-in step is run): `BrowserRunner` in a
  Vercel Sandbox with pinned agent-browser, cookies written into the sandbox only, network limited
  to the recipe's hosts. Tests use a fixture runner; without sandbox credentials the step fails
  with `runner_unavailable`.
- **Drift.** If the ready check fails on the right site and identity (the page changed), the step
  fails with `recipe_stale`: its error names the text that never showed and says to update the
  step's expected text (in the workflow editor, where the `workflows` agent can change it) or to
  capture the page again from a chat. The next scheduled run tries again. No task opens: a
  failed run already shows on the workflow, and ten failed runs in a row suspend it.

## 7. Sign-in lost

- The ready check lands on an identity provider host (`accounts.google.com`,
  `login.microsoftonline.com`, Okta and others in a list) or sees another account: the sign-in
  becomes `needs_login`, one `browser.signin_lost` event (dedupe key per sign-in and loss), and
  every run that needs it waits as `needs_login`.
- A hub listener opens one task for the sign-in's owner ("Sign in to Google Admin so 'Quarterly
  user list' can run"), and the API sends a desktop notification and a Slack DM through the
  owner's `slack_member` link.
- The link opens `/settings/browser-signins/<bsn>?signin=1`: the desktop Browser pane at the
  site's sign-in URL in the owner's partition. When the person has signed in and the ready check
  passes, main saves the cookies through the code flow in 5, the sign-in becomes `active`, the task
  closes and the waiting runs continue.
- In a web browser the link says to open the desktop app (the sign-in comes from its partition).

## 8. Questions, answered

- Sites that bind a session to a device or address: **their captures run on the owner's desktop
  app** (2026-12-04). A sign-in's `runner` is `sandbox` or `desktop`; a fresh sign-in the runner
  finds lost moves to `desktop` by itself, and owners and admins switch it on Browser sign-ins.
  See section 9 and ADR 0058.
- Saving a sign-in from the sandbox browser (web chats): **no** (2026-12-04). Its cookies live in
  the agent's sandbox, where bash can read them, so a session saved from there would already have
  been readable by the agent. Saving stays a desktop action: main reads the partition's cookies
  and sends them to the API without the renderer or the agent seeing them. In a web chat, Browser
  options has no Save sign-in action (`canSaveSignins` needs the desktop bridge).
- Which TSA: **any RFC 3161 authority in `EVIDENCE_TSA_URL`**; DigiCert's free endpoint
  (`http://timestamp.digicert.com`) is the documented default, checked live with
  `openssl ts -verify`. FreeTSA answered 502 when checked.

## 9. Built (2026-12-04)

- Agent: `capture` step in `@comp/core/browser-steps`, the worker's capture, `shared/browser/capture.ts`, the browser tool's upload, instructions, the comp-tools skill and four evals in `evals/evidence/` (opt in with `COMP_EVAL_EVIDENCE=1`; the eve channel grants tool stubs only to the API's caller on the same machine in `eve dev`).
- API: `evidence-captures.ts` (store, stamp, manifest, Verify, export), `browser-evidence/rfc3161.ts`, `browser-signins.ts` (codes, save, seal, vault), `browser-evidence/` (runner, step, resume, notifier, schedule tools), the engine's `browserStep`, the `signin_lost` task rule in `tasks`.
- Desktop: `native-browser/signin.ts` (cookies from the chat's partition to the API, from main).
- Web: capture proof UI on the control sheet, Workspace settings → Browser sign-ins, Save sign-in for workflows in Browser options, the owner's notification.
- Checked live (2026-12-04): the runner's capture script with agent-browser and Chrome on a tall page (1440 × 10348 PNG, cookies loaded and rotated back); the stamped PDF of that capture (6 A4 pages); an RFC 3161 token from DigiCert that `openssl ts -verify` accepts; agent-browser's `screenshot --full` sends only `Page.getLayoutMetrics` and `Page.captureScreenshot` with `captureBeyondViewport`, which the desktop app passes to the tab (`cdp.test.ts`); the four evidence evals against the local agent, twice each (`COMP_EVAL_EVIDENCE=1 eve eval evidence --agent comp`; setup seeds two eval workspaces through `apps/api/scripts/eval-fixtures.ts`).
- Not run live: the runner in a real Vercel Sandbox. Deferred by the user (2026-12-04, "don't test it on Vercel right now"); its script ran locally with the same agent-browser commands.
- "Sign in again" opens its chat with `?renew=<bsn>`, and that chat's save renews that sign-in. Leaving a workspace pauses the leaver's sign-ins at once (an after hook on `/organization/leave`), as removal does.
- Desktop fallback (section 8, first question): built. A sign-in's `runner` is `sandbox` or `desktop`; a fresh sign-in lost on its first run moves to `desktop` by itself, and owners and admins switch it on Browser sign-ins. Desktop jobs (`desktop_capture_job`) ride on the owner's device check-ins; the app captures in a hidden, guarded window in the member's partition and posts what it saw (`POST /api/device-agent/capture-jobs/:id`); the API judges it with `outcomeOf`. Checked live: in Electron, the desktop job runner opened https://example.com in the hidden window through the network guard, matched the expected text, captured the full page and posted it with the device token to the job's route; an unreachable host posted a clean failure. The API's half (job, check-in, judgement, capture, wake, proof) runs end to end on Postgres in `desktop-loop.integration.test.ts`.
- Scheduling needs no saved sign-in (2026-12-04): when none the member may use covers the page, `schedule_evidence_capture` makes their own (`forSchedule`) with `runner: desktop`, so the capture runs in their desktop app with the session they signed in with in the chat's browser.
