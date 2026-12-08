# Glossary

Shared vocabulary for code, tests, issues and docs. Decisions behind these terms are in `docs/adr/`.

**Workspace**: A customer account in Comp AI: a company and its people. Implemented as a better-auth _organization_ (table `workspace`). Say "workspace" in UI copy and new code; better-auth's API keeps the `organization.*` names.

**Member**: A user's membership of a workspace, with a role (`owner`, `admin`, `member`). The creator is the owner.

**Active workspace**: The workspace a session acts in (`session.activeOrganizationId`). Set at sign-in to the most recently joined workspace. Not proof of membership on its own.

**Company**: A CRM record (its pages left the app with ADR 0053; the rows stay) for an organisation a workspace deals with (table `company`): name, optional domain (bare hostname), owner, profile fields, a logo and a primary contact (ADR 0023). Belongs to one workspace; synced to the client through a workspace-scoped shape (ADR 0012).

**Contact**: A person in Comp AI (table `contact`), at one company or none, with an owner. Shown as "Contacts" in the UI.

**Deal**: An opportunity with one company (table `deal`): amount and currency, expected close date, owner and a **stage**. The open stages are Demo booked, Qualified to buy, Decision maker in and Contract sent; Closed won, Closed lost and Unqualified close it, and the last two need a reason (`@comp/core/records`).

**Open pipeline**: The sum of open deals' amounts in the reporting currency (USD); deals in other currencies are counted apart.

**Activity**: A note, call, email, meeting or task logged on a company, contact or deal (table `activity`), plus the stage changes Comp AI writes. A task can be due and done. An email activity holds metadata only; its bodies are served by the API (ADR 0040).

**Shape**: An ElectricSQL stream of the rows of one table that match a filter. The API proxy fixes each shape to the active workspace (ADR 0012).

**txid**: The Postgres transaction id an API write returns. The client keeps its optimistic change until that txid appears in the shape stream.

**Setup**: The `/setup-workspace` step for a signed-in user with no workspace (name + website).

**Session**: A better-auth sign-in, stored in Redis and Postgres and identified by the session cookie. Desktop and browser sessions are separate.

**Desktop handoff**: The desktop sign-in flow (ADR 0007): the system browser signs in with Google, then the app receives a _handoff code_ through its _loopback_ listener and redeems it with its PKCE _verifier_.

**Handoff code**: A single-use, 2-minute code the API gives the desktop app after a fresh sign-in. Stored hashed; only redeemable with the matching verifier.

**Loopback**: The one-shot HTTP listener the desktop app opens on `127.0.0.1:<random port>` to receive the handoff code.

**Guard**: Route `beforeLoad` logic that redirects before render. Each pathless layout guards once: `_guest` (signed out only), `_authed` (signed in; puts `session` in route context) and `_authed/_workspace` (has an active workspace). When the session changes, the app re-runs the guards (`router.invalidate()`) instead of navigating by hand.

**API contract**: The Effect `HttpApi` definition in `@comp/core/api`, shared by server and clients.

**Data contract**: The Prisma 8 schema, `packages/core/src/prisma/contract.prisma`, plus its emitted `contract.json`/`contract.d.ts`.

**Cold entry**: The JS and CSS a first load executes before first render. Budgets: 150 kB JS, 50 kB CSS (brotli), enforced by the web build.

**Renderer**: React DOM or TanStack Redact. Redact in production builds, React DOM in dev (ADR 0002).

**Mount effect**: `useMountEffect`, the only sanctioned effect: subscribing to an external system on mount (ADR 0008).

**Onboarding shell**: The full-window layout for sign-in, setup and route-level states: certificate watermark backdrop, app mark, title, content on frosted glass.

**Pinned**: The sidebar group with the workspace's pages (Companies, Contacts, Deals, Workflows), plus the chats a user pinned, in one order per user (the `sidebar` row, ADR 0018). Each user orders it by dragging; ⌥1–⌥9 open the first nine.

**Peek**: The card that opens when you hover or focus a pinned page: what it holds, its shortcut, and the workspace's members. Its code and data load on hover, before it opens.

**Workspace shell**: The signed-in frame: sidebar, title bar, the current page, ⌘K and the global shortcuts.

**Integration**: How a vendor connects: one entry of the `@comp/integrations` catalog, such as AWS, Google Workspace, Slack or Granola. It names its audience (`workspace` or `personal`), its connect method (`mcp-oauth`, `oauth`, `aws-role` or `api-key`) and its capabilities (`tools`, `scan`). A vendor names its entry in `vendor.integration`; a vendor without one, such as T3 Code, has no Connect.

**Connection**: One account of a vendor, connected through its integration (table `connection`, `cnx_` id). A **workspace connection** is the company's account, made by owners and admins; a **personal connection** is one member's own account, seen only by them. Its status is active, needs reconnect or paused; its credentials are sealed in the API and never leave it.

**Connection key**: The tool prefix of a connection: the integration id, or `<integration>-<n>` for a second account (`aws-2`).

**Needs reconnect**: A connection whose token refresh, role assume or upstream sign-in failed. Its tools and scans stop, and a Reconnect task opens until someone reconnects or disconnects it.

**Link Slack**: A member's link of their own Slack user to the workspace's Slack connection (table `slack_member`), so the Slack channel knows who writes.

**Mailbox**: The Gmail sync state of a member's Google sign-in account (one address), one per Google account, owned by that account's user. It holds the sync position (`history_id`), the scopes Google granted and a status (`active`, `needs_reconnect`, `paused`). It logs into every workspace its owner belongs to. Its tokens stay encrypted in better-auth's `account` row (ADR 0040, ADR 0041).

**Conversation**: An email thread logged as one email activity. It starts from a Gmail thread id in the mailbox that logged it first; a message that has, or replies to, a stored Message-ID joins the same conversation. A key across mailboxes is not built yet (ADR 0040).

**Mail sync**: The API's poll of each mailbox's Gmail history. It logs a message only on an exact address match with a contact, or a reply to a stored message, and stores each message once per workspace by its RFC Message-ID. The agent decides what the mail means (ADR 0040).

**Open-world call**: A tool call that acts outside Comp AI, such as sending an email (`openWorldHint: true`). If it is not read-only, it is risky in every permission mode: Manual and Auto ask, Bypass runs it flagged and Plan refuses it (ADR 0040).

**Access level**: `read` (only the app's read-only tools) or `write` (all its tools). Chosen per connection; nothing is configured per app.

**Gateway**: The MCP server at `/api/mcp` that gives the agent the tools of the workspace's active connections and the caller's own personal ones, named `<connection key>__<tool>`. better-auth MCP issues its tokens (ADR 0013).

**Skill**: Instructions the agent loads when they apply, shared by everyone in a workspace. Copied from skills.sh or written in Comp AI; starts enabled; any member can disable it (ADR 0015).

**Custom connector**: A remote MCP server an owner or admin added by URL, with the audience they picked. It must support MCP OAuth; it then works like a built-in integration (ADR 0013).

**Memory**: What Comp AI remembers about a subject: the workspace's own company, or one company, contact or deal. Stored in Supermemory, one namespace per subject (ADR 0014).

**Research queue**: Retired (ADR 0038). Research is now the `research-<kind>` system workflows on the `workflows` queue, with slots per workflow. A queued company or contact is still `pending` ("Research queued"), then `running` ("Researching") when its run starts.

**Source**: A document memory reads facts from: website research, the agent's research on a contact or deal, a member's note, a chat, a sent email, or a fact the assistant saved. Each has a stable id, so saving it again replaces it.

**Fact**: One statement Supermemory extracted from sources. Members can forget a wrong fact; a newer fact can replace an older one.

**Memory copy**: The read-only copy of every memory in Postgres (`memory_source`, `memory_fact`) that Electric syncs to the client, so the memory graph and ⌘K read local data (ADR 0017, ADR 0037). Supermemory stays the store. Only the API's `Memory` service writes the copy, through the `memory-copy` job after each write.

**Settings**: Pages under `/settings`; the sidebar swaps to their links. Workspace settings (General, Workspace Memory) are shared by every member; personal settings (Profile: name, picture, theme) are the user's own.

**Memory graph**: The canvas of a memory's sources and the facts read from them, drawn from the memory copy, in Workspace settings → Workspace Memory and on the Knowledge tab of each company, contact and deal.

**Jev**: The decision model (`typesafe-ai/jev` on the Vercel AI Gateway) that judges each chat message and sent email: sensitive, lasting, which company, already known, or a correction. Thresholds in `@comp/memory/jev` decide what is kept.

**Chat**: A conversation with the agent (table `chat`), backed by one eve session. Private to the person who started it, its **starter** (ADR 0018, ADR 0048), until the starter shares it by link (ADR 0066). Only the starter sends, renames, deletes or shares it.

**Shared chat**: A chat whose starter turned on sharing by link (`chat.shared_at` is set). Any member of the chat's workspace can read it; nobody else can. It stays out of the readers' own chat lists. "Private" in the UI means not shared (ADR 0066).

**Share link**: `/chats/<chatId>?workspace=<workspaceId>`. When another workspace is active, opening the link switches the member to the link's workspace first. Copy link also turns sharing on, and reports the link copied only once the chat is shared (ADR 0066).

**Reader**: A member who opens a shared chat that they did not start. A reader sees the messages, the reasoning and the published artifacts, and only the names and states of other tool calls. A reader cannot send, answer prompts or use the agent proxy (ADR 0066).

**Chat kind**: What a chat did, as one stored word: `evidence`, `browser`, `preview`, `research` or `chat`, highest first. It only moves up. Overview shows it on the chat's row (ADR 0064).

**New chat**: The composer on Overview (`/`), pinned to the bottom of the page under Coming up and the chats. New chats are private.

**Folder**: A personal group of chats in the sidebar. Kept in the user's `sidebar` row; teammates never see it.

**Recents**: The sidebar list of the chats you started that are not pinned and not in a folder, newest message first (ADR 0034).

**Prewarmed session**: An eve session the API creates before the first message and keeps in Redis for 10 minutes, so a new chat answers sooner.

**Agent proxy**: `/api/chats/<chatId>/agent/*`. The only way a browser reaches the agent; only the chat's starter can use it (ADR 0018, ADR 0066). A reader reads the chat's filtered history through `/api/chats/<chatId>/history` instead.

**Agent activity**: What the chat's browser agent is doing now, as the Browser pane shows it: a shot, a navigation, a scroll, a tab change or a wait. The worker sends one start and one end per step (`{t: "activity"}`), the pane keeps only the latest, and `AgentActivity` draws it over the page as a chip and a cue (ADR 0065). Clicks and typing are shown by the agent's cursor instead.

**View hold**: The Browser pane keeps showing the page as it was while a shot widens or grows it, so the person never sees the reflow. The sandbox worker drops frames and the person's mouse input and queues their keys; the desktop app covers the tab with a still. It ends with a still of the page as it is again (ADR 0065).

**Permission mode**: How much the agent may do in a chat without asking: Manual (asks before every change), Auto (asks only before risky calls) or Bypass permissions (runs everything). Picked beside Send (ADR 0019).

**Enrichment**: Filling a record from outside data: a person's work email, phone, LinkedIn, title and photo, or a company's headcount, founded year and key people. Done by the agent through treg's routed lookups (ADR 0027), never by the API on its own.

**Usage event**: One paid lookup (or a free cache hit) for a workspace (table `usage_event`): what it cost us (`cost_micro`) and what the workspace pays (`price_micro`), in micro-USD. The billing ledger (ADR 0027).

**Verified email**: An address whose mailbox check said it accepts mail (`email_status` `valid`). A **catch-all** address is at a domain that accepts any address, so it can't be confirmed; it fills an empty email field but shows as "Catch-all".

**People search**: Finding people who aren't in Comp AI yet by a description, a company's domain, a title or a name (`comp__find_people`). Its rows are directory listings until someone adds them.

**Workflow**: A workspace's graph of steps, with triggers and versions (table `workflow`, ADR 0038). It has a draft and at most one active version. Shown on the Workflows page.

**System workflow**: A workflow made from a preset (`owner_kind = system`, `preset_key`, `preset_version`). If nobody changed it, it takes each newer preset version by itself; a changed one shows "update available" with Compare and Reset to default. Only owners and admins change it. The core checks are system workflows (ADR 0057); research and Fill the rest were, and are retired.

**Preset**: A system workflow's definition in code: key, version, name, concurrency, and the graph with its step code as text. Its version goes up with every change. The check presets (`check:<id>`) are built in `apps/api/src/domains/hub/check-presets.ts`; their version is the listener's version plus the check's revision.

**Trigger**: What starts a run: an event from the catalog, a schedule, or a member who presses Run (a manual run, with an optional manual input). Triggers are part of each version's definition.

**Step**: A node of a workflow. A **code step** is TypeScript that runs in an eve sandbox of the `workflows` agent. An **agent step** is a `comp` agent session with a skill, a task and typed return fields. An **`each` step** runs once per batch of a list.

**Run**: One execution of a workflow version: a `workflow_run` row, one `workflow_step_run` row per step, and one `workflow_step_item` row per batch of an `each` step. Its driver (`workflow_run.driver`) says who moves it: `engine`, `hub` (a delivery of a check) or `scans` (a scan); the engine moves only its own.

**Check summary**: The built-in step's output on a check's run: the batch size, the rows written by kind and the events emitted (`CheckSummary`), counted through `ctx.tally`. A scan's run has a `ScanSummary`.

**Preview run**: A run of the draft, saved as a version with source `preview` that is never active. Reads are real; every write is recorded as "would do" and not made.

**Event**: A fact the API writes to the `workflow_event` outbox in the same transaction as the change, such as `control.state_changed`. Its payload holds ids and fixed codes only, decoded by the catalog in `@comp/core/events` (ADR 0054). Customer events show in the workflow trigger picker; internal events only feed the hub; the CRM's events are retired. Steps can emit only the `*.researched` events and `field.filled`.

**Step SDK**: `comp`, the object passed to every code step: `comp.tools`, `comp.apps`, `comp.retry`, `comp.wait`, `comp.skip`, `comp.emit` and `comp.log`. Its types are `@comp/workflows/sdk`.

**Step token**: The `comp1.` token the engine mints for one code step execution: it names the run, the step, the attempt, the granted tools and whether it is a preview, and lasts the step's limit plus a minute. Only `/api/agent/workflows/step-tool` accepts it.

**Workflow editor**: The page at `/workflows/<id>`: the `workflows` agent's chat beside the canvas, the step detail and the logs (ADR 0039).

**Comp AI**: The product name in the app. Code, packages and infrastructure use `comp` (ADR 0053).

**Tab**: One fixed row of the sidebar: Overview, Tasks, People, Policies, Vendors, Risks or Workflows. Tabs do not move.

**Overview**: The page at `/`: Coming up (today and the next days with the viewer's open tasks, five days at a time), the chats they started, by day, and the New chat composer at the bottom (ADR 0063).

**Selection bar**: The pill that floats at the bottom of a list while one or more rows are selected: the count, × to clear, and the actions for the selected rows. On Overview it has Add to folder and a "…" menu with Pin, Copy links and Delete. Escape clears the selection (ADR 0066).

**Catalog**: The SCF and STRM reference data in the `scf_*` tables, one set per release. It is the same for every workspace and never syncs to the browser.

**Release**: One import of the catalog, such as `scf-2026.3-strm-2026.3-r1`. Rows never change after publication.

**SCF control**: A control of the catalog, such as `IAC-02`. A workspace's catalog control keeps its SCF id as its code, so signals and links that name it by code name the SCF control.

**Focal document**: A law, standard or framework that STRM maps to SCF controls, named by its FDI, such as `general-aicpa-tsc-2017`.

**Framework**: What a workspace adopted or made (table `framework`): a focal document (or two, for ISO 27001) with source `catalog`, or a custom framework (ADR 0067).

**Requirement**: One element of a framework, such as `CC6.1` (table `requirement`): an element of a focal document copied into the workspace, or a custom requirement that a member or the agent added to any framework. Owners and admins can change, remove and restore it (ADR 0067).

**Requirement link**: A requirement, a control, a relation (Equal, Subset Of, Intersects With) and a strength from 1 to 10 (table `requirement_control`). A catalog link is one STRM row. A custom link is Equal at strength 10 unless the agent names others (ADR 0067).

**Control**: A workspace's copy of an SCF control in scope, or a custom control (table `control`), with a code, a status, an owner and derived state. Every framework of the workspace shares it. Its code is in `control.scf_id`: the SCF id for a catalog control, a custom code otherwise (ADR 0067).

**Evidence item**: What a control needs as proof (table `evidence`): an item of the SCF evidence request list, an `ATT-<scf id>` attestation, or a custom item such as `E-IAC-C1` (ADR 0067).

**Source** (of a row): Where a framework, requirement, requirement link, control or evidence item comes from: `catalog` (copied from the catalog by adoption) or `custom` (made by a member or the agent). Not the same as a signal source (ADR 0067).

**Custom framework**: A framework with source `custom`, such as a company's own standard or a customer's questionnaire. It has no release and no focal documents, its key is `custom-<slug>` and never changes, and it scores by `leaf`. Restore goes through adopt by key, like a catalog framework (ADR 0067).

**Custom control**: A control with source `custom`, for what SCF does not have. Its code, such as `CUSTOM-1`, never has the shape of an SCF id. Rule adapters never target it; it passes through its status, its proofs and its policy and risk links (ADR 0067).

**Edited**: A catalog requirement, requirement link, control or evidence item that a member or the agent changed (`edited_at`). Adoption, restore and a release move never overwrite it (ADR 0067).

**Removed**: A requirement or requirement link with `removed_at` set. Scope, claims and the score skip it, and adoption never brings it back. Nothing is hard deleted: a restore clears the mark, and the links removed with a requirement come back with it (ADR 0067).

**Proof**: One piece of evidence for an evidence item, from a member, a signal, a workflow or the agent (table `evidence_proof`). Proofs are added or revoked, never edited.

**Evidence capture**: A page that trusted code captured as evidence: the browser tool in a chat or a workflow's browser runner, never the agent itself (table `evidence_capture`, ADR 0058). It keeps the original PNG, a stamped PDF, a manifest and, when a timestamp authority answered, an RFC 3161 token. A proof can carry one.

**Browser sign-in**: The saved session cookies of one account on one site, sealed and opened only by the browser runner, so a scheduled capture can run without the desktop app (table `browser_signin`, ADR 0058). Owners and admins save one from the desktop Browser pane. It is `active`, `needs_login` (its runs wait) or `paused` (its owner left).

**Signal**: One source's state against one control, by its code: `pass`, `fail`, `accepted` or `void`, with a severity, a fix-by date and optional proof (table `control_signal`).

**Signal source**: A module row that produces signals: a vendor finding, a pentest run or finding, a vendor, a customer requirement, a policy, the risk register, a risk acceptance, a check kind of the workforce or a device check kind.

**Source link**: A link from a signal source to an SCF control, from Jev, a rule or a member (table `source_control_link`).

**Capability**: What a connection gives: `tools` (for the agent and workflows) or `scan` (a Prowler scan).

**Scan**: One Prowler run on a connection with the `scan` capability, on its interval or on demand (table `vendor_scan`). It runs in a Vercel Sandbox that reaches only the provider's hosts. A **full** scan covered every check; only a full scan with an explicit PASS verifies a fix.

**Vendor finding**: One failed check from a scan, on one resource of a vendor (table `vendor_finding`). Its signals are signals of that vendor.

**Fix proof**: The proof a finding gives when a full scan verifies its fix: the check, the resource, the dates and the scan. A pentest finding gives one when a retest or a later pentest no longer finds it, naming both runs. A finding that a person closes gives none.

**Pentest**: One Strix run against one of the workspace's apps on its own domain (table `pentest_run`), in a Vercel Sandbox that reaches only that app and the model. A finished full run proves the test took place for a year.

**Retest**: A pentest run that checks one finding again (`trigger = retest`). It resolves or keeps that finding and nothing else.

**Pentest finding**: One vulnerability a pentest found on an app (table `pentest_finding`): open, resolved, accepted or reopened. Only a run resolves it.

**Signal adapter**: The one module part the hub calls: it reads a source and returns its signals. It also holds the module's task rules, clock columns and link text (`@comp/compliance/adapters`).

**Counting proof**: A proof that is not revoked and whose `valid_until` is empty or later than now.

**Counting check**: A person check with status `passed` or `exempt` whose `valid_until` is empty or later than now.

**Hub**: The event bus and its listeners (`Hub` service, `hub` queue).

**Listener**: Code that the hub runs for given events, as a direct BullMQ job (ADR 0054). Each listener is the built-in step of one system check.

**System check**: A system workflow (`check:<id>`) whose first step is a locked built-in step that the API runs: a hub listener, or vendor scans (ADR 0057). Each delivery or scan is one of its runs. Owners and admins can pause it and add steps after it.

**Built-in step**: A step of kind `builtin` (`hub:<listener>` or `scans:scan`) that the hub or the scans queue runs, never eve. Nobody can edit, move or delete it.

**Delivery**: One event for one listener (table `hub_delivery`): pending, running, done, failed, or paused while its check is paused. Each is one run of the workspace's check (`run_id`).

**Clock**: The hub job that turns times that pass (fix-by dates, expiries) into events.

**Reconcile**: A listener's full rebuild of its output for one workspace from current rows. Replay and backfill use it.

**Hub task**: A task that a hub listener opens and closes (`producer` `hub:<listener>`). Members can reassign it but cannot complete it.

**Task**: A row of the `task` table: work for a member, made by a member, the agent, a workflow or the hub. It can link a record, such as a control, a framework or a requirement. The CRM's `activity` tasks leave the app with activity.

**Person**: Someone who works for the workspace's company (table `person`). A person can be a member or not.

**Person check**: One check on a person: a background check, a policy acknowledgement, an awareness course, a device or a departure (table `person_check`).

**Policy fact**: A tool a policy's text names for one purpose (`identity_provider`, `device_management`, `cloud_provider`, `code_host`, `ticketing`), or `none` (`policy.facts`). Publishing a version copies its facts to the policy.

**Policy drift**: A policy states a tool fact, such as the identity provider, that the workspace no longer uses. It opens a drift task, and the agent drafts a fix that the approver publishes or declines.

**Drift draft**: A policy version the agent drafts for a drift (`source = drift`, with its `drift_fact`). It never publishes itself.

**Policy template**: A Markdown policy that Comp AI ships, with placeholders for the company and its tools (`@comp/compliance/policy-templates`).

**Customer requirement**: A duty that a vendor's report puts on its customers (a CUEC), linked to a workspace control (table `vendor_requirement`).

**Risk acceptance**: A dated decision to accept a risk, with an expiry. It stops a linked finding from blocking evidence until it expires (table `risk_acceptance`).

**Score**: A framework's weighted share of met requirements, 0 to 100.

**Device**: A laptop or desktop enrolled by the Comp AI desktop app for one person, with its newest checks (table `device`). A removed device keeps its row.

**Device checks**: The checks the Comp AI desktop app runs on the computer it is installed on, such as disk encryption and the firewall (each platform has its own checks), reported with their evidence (ADR 0056). The app enrols itself with a one-time code and checks in with its own token, never a session. There is no separate device agent app.

**Fleet signal**: The `device` adapter's signal for one check kind: it passes when every device of an active person passed that check at a check-in within 7 days.

**Stale device**: A device with no check-in for 7 days (`device.stale`).

**Trust claim**: A control that the public trust center may show as met (table `trust_claim`). It is eligible while its framework is active and its control is `passing`.

**Trust center**: What a workspace publishes about itself: its frameworks with their eligible controls, its subprocessors and its published policies. Publishing copies them into `trust_center.content`; the site is stale when the current content differs from that copy.

**Lost claim**: A claim the published site shows that is no longer eligible (`trust_center.claim_lost`).
