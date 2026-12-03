# Comp AI and the compliance hub

Status: proposed (2026-12-03). Not built.
Owner: Lewis
Reference: comp-neo at `d1ecc95`: `packages/frameworks` (catalog import), `packages/db/src/framework-copy.ts` (adoption), `packages/events` and `apps/trigger/src/events` (event bus), `packages/framework-provisioning` (evidence jobs), `apps/trigger/src/cloud-scans/classification.ts` (Jev control links). SCF 2026.3 workbook and the 268 STRM 2026.3 workbooks.
ADR: [0053 "Comp AI, a compliance platform"](../../docs/adr/0053-comp-ai-compliance-platform.md) and [0054 "The compliance hub"](../../docs/adr/0054-compliance-hub.md). 0053 supersedes parts of 0018, 0023, 0024, 0025, 0027, 0029, 0038 and 0040. 0054 supersedes parts of 0038.

## 1. Summary

The CRM becomes **Comp AI**, a compliance platform. The stack, the chat, the workflows and the desktop app stay. Three things change:

- **The shell.** The sidebar has seven fixed tabs: Overview, Tasks, People, Policies, Vendors, Risks and Workflows. Overview is the chat page at `/`, with three framework score cards above the composer. The CRM pages leave the app; their data stays.
- **The catalog.** SCF 2026.3 with STRM 2026.3 is the one control catalog. A framework is an STRM focal document. A workspace copies the controls and requirements of the frameworks it adopts. Each SCF control is one row per workspace, shared by every framework.
- **The hub.** Every module plugs into one event bus once. A module writes events to the outbox in its own transaction. Hub listeners run as direct BullMQ jobs. They turn module facts into **control signals**, and generic writers turn signals into evidence proofs, owner tasks, control state, risks and trust claims. Because signals name SCF controls, one change updates every framework at once.

Workflows stay for the workflow agent and for custom automations, such as a Slack post or a Jira issue. Workflow triggers read the same event catalog.

## 2. Goals and non-goals

**Goals**

1. Every string that a person reads says "Comp AI". Internal `crm` identifiers stay (0053).
2. The sidebar shows Overview, Tasks, People, Policies, Vendors, Risks and Workflows, plus Pinned chats, Folders and Recents.
3. Overview shows the workspace's frameworks and their scores above the chat.
4. Tasks, People, Policies, Vendors and Risks are full record kinds: a synced list, a sheet, a create sheet, a hotkey and ⌘K.
5. The SCF and STRM catalog imports with no loss. In phase 1, a workspace can adopt SOC 2, ISO 27001:2022, the HIPAA Security Rule and GDPR.
6. One hub keeps controls, evidence, tasks, risks and the trust center in step for every module and framework. A new module, scanner or framework plugs in once.
7. Cloud findings use Jev's control link, open control owner tasks, write fix proof, and link a `wont_fix` issue to a risk acceptance with an expiry.

**Non-goals (this spec)**

- Plans and framework entitlements. Any owner or admin can adopt any supported framework (section 15).
- A public trust center site. The hub keeps trust claims ready; the site is a later module.
- Removal of the CRM tables. A later ADR does it after an export.
- An employee portal for people who are not members (section 15).
- A port of every comp-neo module. This spec defines what the hub needs from each one.

## 3. Terms (add to `GLOSSARY.md`)

| Term | Meaning |
|---|---|
| Comp AI | The product name in the app. Code, packages and infrastructure keep `crm` (ADR 0053). |
| Tab | One fixed row of the sidebar: Overview, Tasks, People, Policies, Vendors, Risks or Workflows. Tabs do not move. |
| Overview | The page at `/`: framework score cards above the chat composer. It replaces New chat. |
| Catalog | The SCF and STRM reference data in the `scf_*` tables, one set per release. It is the same for every workspace and never syncs to the browser. |
| Release | One import of the catalog, such as `scf-2026.3-strm-2026.3-r1`. Rows never change after publication. |
| SCF control | A control of the catalog, such as `IAC-02`. Signals and links name SCF controls. |
| Focal document | A law, standard or framework that STRM maps to SCF controls, named by its FDI, such as `general-aicpa-tsc-2017`. |
| Framework | A focal document (or two, for ISO 27001) that a workspace adopted (table `framework`). |
| Requirement | One element of a focal document, such as `CC6.1`, copied into the workspace (table `requirement`). |
| Requirement link | One STRM row: a requirement, an SCF control, a relation (Equal, Subset Of, Intersects With) and a strength (table `requirement_control`). |
| Control | A workspace's copy of an SCF control in scope (table `control`), with a status, an owner and derived state. Every framework of the workspace shares it. |
| Evidence item | What a control needs as proof, from the SCF evidence request list or an attestation (table `evidence`). |
| Proof | One piece of evidence for an evidence item, from a member, a signal, a workflow or the agent (table `evidence_proof`). Proofs are added or revoked, never edited. |
| Signal | One source's state against one SCF control: `pass`, `fail`, `accepted` or `void`, with a severity, a fix-by date and optional proof (table `control_signal`). |
| Source | A module row that produces signals: a cloud issue, a pentest finding, a vendor document, a policy, a person check or a device. |
| Signal adapter | The one module part the hub calls: it reads a source and returns its signals (`@crm/compliance/adapters`). |
| Hub | The event bus and its listeners (`Hub` service, `hub` queue). |
| Listener | Code that the hub runs for given events, as a direct BullMQ job (ADR 0054). |
| Delivery | One event for one listener (table `hub_delivery`): pending, running, done or failed. |
| Clock | The hub job that turns times that pass (fix-by dates, expiries) into events. |
| Reconcile | A listener's full rebuild of its output for one workspace from current rows. Replay and backfill use it. |
| Hub task | A task that a hub listener opens and closes (`producer` `hub:<listener>`). Members can reassign it but cannot complete it. |
| Person | Someone who works for the workspace's company (table `person`). A person can be a member or not. |
| Person check | One check on a person: a background check, a policy acknowledgement, an awareness course, a device or a departure (table `person_check`). |
| Policy drift | A policy states a tool fact, such as the identity provider, that the workspace no longer uses. |
| Customer requirement | A duty that a vendor's report puts on its customers (a CUEC), linked to a workspace control (table `vendor_requirement`). |
| Risk acceptance | A dated decision to accept a risk, with an expiry. It stops a linked finding from blocking evidence until it expires (table `risk_acceptance`). |
| Score | A framework's weighted share of met requirements, 0 to 100 (section 7). |
| Trust claim | A control that the public trust center may show as met (table `trust_claim`). |

"Task" here means a row of the `task` table. The CRM's `activity` tasks leave the app with activity.

## 4. Product

### 4.1 The name

Change these user-visible strings. Web: `apps/web/index.html` (`<title>Comp AI</title>`), `components/shell/app-sidebar.tsx`, `routes/_guest/sign-in.tsx`, `components/route-states.tsx`, `components/workflows/panel-boundary.tsx`, `components/memory/memory-view.tsx`, the settings pages, `components/connections/slack-card.tsx`, `lib/record-agent.ts` and `packages/ui/src/patterns/workflow/copy.ts`. Desktop and API: `apps/desktop/package.ts` (description), `apps/desktop/src/loopback.ts`, `apps/api/src/http/routes.ts` (the OAuth result page), `apps/api/src/http/slack.ts`, `apps/api/src/services/desktop-handoff.ts`, `apps/api/src/services/Connections.ts` (`clientName`), `packages/core/src/auth/mcp.ts` (client name), and the runner strings in `packages/workflows/src/runner`.

- Run `bun run generate:runner-source` in `packages/workflows` after the runner strings change.
- The agent prompts change from "CRM" to "Comp AI, a compliance platform": `apps/agent/agents/crm/agent/instructions.md`, `instructions/record.ts`, `lib/agent-context.ts`, `channels/slack.ts` (`botName: "Comp AI"`), `lib/gateway-auth.ts`, `lib/crm-memory.ts`, `hooks/chat-title.ts`, `hooks/workflow-settle.ts`, the memory prompts in `apps/api/src/services/Memory.ts`, `fact-judge.ts`, `fact-subject.ts`, and `packages/memory/src/recall.ts` and `jev.ts`.
- `packages/core/src/auth/server.ts` `appName` changes to "Comp AI" only after a check that no passkey or authenticator issuer reads it.
- `packages/integrations/src/catalog.ts` keeps "Attio CRM", "Close CRM" and "Streak CRM": those are other products.
- Keep every internal identifier of ADR 0053: `@crm/*`, `crm__`, `crm1.`, `crm-agent`, the Redis prefix, `agents/crm`, the bucket, `crm:*` storage keys, the desktop partition, `CrmApi` and the `CRM_*` variables.

### 4.2 The sidebar

```
[toggle] [search] [back] [forward]           title bar row, as now
Overview     dashboard        /              ⌥0
Tasks        task             /tasks         ⌥1   (count of my open tasks)
People       user--multiple   /people        ⌥2
Policies     policy           /policies      ⌥3
Vendors      partnership      /vendors       ⌥4
Risks        warning--hex     /risks         ⌥5
Workflows    flow             /workflows     ⌥6
Pinned chats                                 ⌥7–⌥9
Folders
Recents
footer: Connections, UpdateButton, WorkspaceMenu (Settings)
```

All icons exist in `@carbon/icons` 11.92.0 as `@carbon/icons/es/<name>/16.js`.

- **Tabs.** `apps/web/src/lib/pages.ts` holds the seven tabs as a `const` array of `{ id, label, to, icon, description, shortcut }`. Tabs are not in the pinned order. `NavLink` keeps its ForesightJS preload, its hover warm-up and its peek card (`peek-content.tsx`).
- **Order.** `pinned-order.ts` keeps only `chat:<id>` keys. `normalizeOrder` drops `page:` keys, as it drops unknown keys now. The server's `parsePinKey` (`@crm/core/chat`) keeps `page` as a kind for one release, so old rows still decode.
- **Shortcuts.** `lib/shortcuts.ts`: `newChat` (⌥0) becomes `overview`. `pinnedShortcut(i)` now serves tabs at `i < 7` and chats after them. `components/shell/shortcuts.tsx` binds ⌥1–⌥6 to tabs and ⌥7–⌥9 to the first three pinned chats.
- **Groups.** `ChatNav` renders `PinGroup "Pinned chats"`, `FoldersGroup` and `RecentsGroup`. The `PinGroup "Pinned"` of pages goes. `lib/sidebar-sections.ts`: `SidebarSection` becomes `"pinned-chats" | "folders" | "recents"`. Tabs do not collapse.
- **Header.** The "Ask CRM" New chat button goes: Overview is the new chat. The wide header keeps the toggle and `TitleBarControls`. Overview prewarms the chat on pointer enter and focus, as the old button did.
- **Footer.** The `StackedCard` with `GoogleMailCard` and `SidebarSlackCard` goes. Connections, `UpdateButton` and `WorkspaceMenu` stay.
- **Rail.** `RailContent` shows the seven tab icons, each in a `HotkeyTooltip`, then the footer (amends 0035). Under 72rem the toggle and search stay at the top (0036).
- **Tasks count.** The Tasks row shows the number of open tasks assigned to the viewer in `tabular-nums text-muted-foreground`, from the synced `task` collection. No number shows at zero.
- **Settings.** `lib/settings.ts`: Workspace gets **Frameworks** (`/settings/frameworks`). **Workspace Fields** goes. General loses `CurrencySettings` and `TrackingSettings`.

### 4.3 Overview

`/` keeps `NewChatForm` (`routes/_authed/_workspace/index.lazy.tsx`). The framework cards go in a new block above the page title.

```
┌ SOC 2 ─────────┐ ┌ ISO 27001:2022 ┐ ┌ HIPAA Security ┐
│ 76%            │ │ 58%            │ │ 31%            │
│ 52 of 69 met   │ │ 140 of 218 met │ │ 27 of 87 met   │
│ ▬▬▬▬▬▬▬▬▬▬──── │ │ ▬▬▬▬▬▬▬─────── │ │ ▬▬▬─────────── │
└────────────────┘ └────────────────┘ └────────────────┘
            Show 1 more framework ⌄
              What's on your mind?
        [ composer ........................ ]
```

- **Pattern.** `packages/ui/src/patterns/framework-scores.tsx` exports `FrameworkScores` and `FrameworkScoreCard`. The app passes rows and handlers only.
- **Card.** `Card` with `CardTitle` (the framework name, `truncate`), the score as `text-2xl font-medium tabular-nums`, one muted line "52 of 69 met" (`truncate`), and `Progress` at 2px. The card has no colour for state. The whole card is a button that opens the framework sheet (`?sheet=framework:<id>`).
- **Grid.** Three columns when the block's container is at least 42rem, one column below it. This is the one container point of AGENTS.md. The cards are not a `CardGrid`: the composer column is 48rem wide, and `CardGrid` needs 30rem per column. The strip has a fixed three-slot design, and this is a stated exception.
- **More.** With more than three frameworks, a `Collapsible` trigger "Show N more frameworks" (`chevron--down`) opens the rest in the same grid. The open state is per viewer in localStorage (`crm:overview-frameworks:<userId>`), read with `useSyncExternalStore`, as `lib/sidebar-sections.ts` does. The trigger snaps under keyboard modality.
- **Order.** `framework.sort`. Members change it by drag on Settings → Frameworks.
- **Empty.** With no framework, one card shows "Add a framework" and the line "Pick SOC 2, ISO 27001 or another framework to see your score." The card links to `/settings/frameworks`.
- **Data before render.** The route loader prewarms the chat, as now, and starts the `framework`, `requirement`, `requirement_control` and `control` collections through a dynamic import. The cards render in their own `Suspense` boundary with a three-card `Skeleton`, so the composer never waits for them.
- **Score.** `frameworkScore()` from `@crm/compliance/score` runs on the live rows in render (section 7). Nothing stores the live score.
- **Motion.** The cards wrapper has `animate-enter`; the title has `enter-delay-1` and the composer `enter-delay-2`. A score change does not animate.
- **Copy.** The title stays "What's on your mind?". The line under it becomes "Ask about your controls, evidence, vendors or risks."

### 4.4 Tasks (`/tasks`)

- **List.** `RecordsPage` (`create="task"`) with `TasksTable`, built on `RecordTable` (`components/records/record-table.tsx`), `useListTable` and `DataTable`.
- **Columns** (each with a `kind`): Title (`select-text`, truncate), Status, Assignee (avatar and name), Due (`FormattedDate`, "Overdue" in `text-foreground font-medium`), Source (Member, Cloud, Pentest, Vendor report, Policy, People, Evidence, Risk, Workflow, Agent), Control (the SCF id, such as `IAC-02`), Frameworks (derived through the control's requirement links), Priority.
- **Facets.** Status, Assignee, Source, Framework, Priority. Saved views: "My open tasks" (default), "All open", "Done".
- **Row menu.** `RecordRowMenu`: Open, Assign, Set due date, Complete (member tasks only), Archive (member tasks only).
- **Bulk.** Assign, Set due date, Complete (member tasks only).
- **Sheet** (`task`, tabs: overview). `RecordHeader` with the title and the source. `RecordStats`: status, assignee, due, priority. Then the description and the links (control, evidence item, risk, source record). A hub task also shows its `closes_when` line, such as "Closes when a scan confirms the fix."
- **Hub tasks.** Complete and Archive are not shown. Assign and due date stay. A member who disagrees with a hub task changes its source: a `wont_fix` with an acceptance, a not-applicable control, or a paused evidence item.
- **Create.** ⌥⇧T opens `CreateTaskSheet` (title, description, assignee, due date, optional control).

### 4.5 People (`/people`)

- **List.** Columns: Name (avatar, `select-text`), Email, Title, Department, Manager, Employment (Employee, Contractor), Status (Joining, Active, Leaving, Left), Checks (for example "3 of 4", derived from `person_check` rows), Started.
- **Facets.** Status, Employment, Department, Checks (complete or incomplete).
- **Sheet** (`person`, tabs: overview, checks, tasks). The Checks tab lists each check kind with its state, date, expiry and proof. Actions: Record a check, Mark as left.
- **Create.** ⌥⇧P (P was contact; contact leaves) opens `CreatePersonSheet`: name, email, title, department, manager, employment, start date.
- **Members.** A member who joins the workspace becomes a person by email (listener `people-directory`).
- **Mark as left.** The status becomes `leaving` and the person gets a departure check. The hub opens departure tasks: revoke access, collect devices (phase 4).

### 4.6 Policies (`/policies`)

- **List.** Columns: Name, Status (Draft, In review, Published, Archived), Owner, Approver, Next review, Controls (count), Signed (for example "18 of 20", derived), Updated.
- **Sheet** (`policy`, tabs: overview, document, controls, signatures, agent). The document tab shows the published version as Markdown and the draft beside it when one exists. "Drafted for drift: Okta → Google Workspace" shows over a drift draft. Actions: Submit for review, Approve and publish (approver only), Decline.
- **Create.** ⌥⇧O opens `CreatePolicySheet`: name, owner, approver, review frequency, controls. The body starts empty or from the agent: "Draft it for me" starts a chat with the `draft-policy` skill.
- **Sign.** A member opens a published policy and presses **Acknowledge**. This writes a `policy_acknowledgement` person check.

### 4.7 Vendors (`/vendors`)

- **List.** Columns: Name with `EntityLogo` (the logo comes through `ImageCache.logo` and the `Brand` service, as company logos do now), Category, Criticality, Status, Owner, Review due, Report (the newest report's kind and "valid to Mar 2027"), Subprocessor.
- **Facets.** Status, Criticality, Category, Report (current, expiring, expired, none), Subprocessor.
- **Sheet** (`vendor`, tabs: overview, documents, requirements, risks, agent). Documents lists each report with its period, opinion, exceptions and expiry; Upload adds one. Requirements lists the customer requirements from reports, each with its linked control and state.
- **Create.** ⌥⇧V opens `CreateVendorSheet`: name, website, category, criticality, owner, data shared, subprocessor.

### 4.8 Risks (`/risks`)

- **List.** Columns: Title, Category (the SCF risk group), Inherent (likelihood × impact, 1–25), Residual, Treatment (Mitigate, Accept, Transfer, Avoid, Undecided), Status (Open, Closed), Owner, Source (Member, Cloud, Pentest, Vendor report, Control gap), Review due, Accepted until.
- **Facets.** Status, Treatment, Category, Source, Owner.
- **Sheet** (`risk`, tabs: overview, controls, acceptances, agent). **Accept** opens a form: note, residual likelihood and impact, and expiry (at most 365 days). Only owners and admins see it.
- **Create.** ⌥⇧R opens `CreateRiskSheet`: title, description, category (optional SCF risk such as `R-AC-4`), likelihood, impact, owner, controls.

### 4.9 Frameworks and controls

- **Settings → Frameworks** (`/settings/frameworks`, `SettingsPage`). It lists the supported frameworks (section 6.5), each with **Add** for owners and admins. Adopted frameworks show their score, **Archive** and a drag handle for order.
- **Framework sheet** (`framework`, tabs: overview, requirements, controls). Overview: the score, "met of scored", controls by state, and the "No SCF control" count. Requirements: a `DataTable` of requirements with code, name, score and state. A row opens a requirement panel with its controls and their relations. Controls: the framework's controls.
- **Control sheet** (`control`, tabs: overview, evidence, findings, frameworks, tasks, agent). Overview: SCF id, name, description (loaded through `GET /api/controls/:id`), status, owner, weight, cadence and state. Evidence: each evidence item with its proofs; **Add proof** uploads a file or writes an attestation. Findings: the control's signals with source, outcome, severity and fix-by. Frameworks: each requirement that maps the control, with its relation.
- **Control state** shows as an icon and a word, never a hue: Passing (`checkmark--outline`), Failing (`warning`), Incomplete (`incomplete`), Accepted (`task--complete`), Not applicable (`subtract--alt`).
- **⌘K.** An SCF id in the palette, such as `IAC-02`, opens that control's sheet when the control is in scope.

### 4.10 What leaves the app

| Part | Change |
|---|---|
| Routes `companies`, `contacts`, `deals` | Redirect to `/`, as `/spaces` does |
| `RECORD_KINDS` | Becomes `["task","person","policy","vendor","risk","framework","control"]` (`lib/records.ts`) |
| `components/{companies,contacts,deals}/*`, `contact-intel.tsx`, `records/activity-feed.tsx`, `records/record-mentions.tsx` | Deleted from the web app |
| `CREATE_KINDS` | Becomes `["task","person","policy","vendor","risk"]` (`lib/create-sheet.ts`) |
| ⌥⇧C, ⌥⇧D, ⌥⇧E | Removed |
| `MailComposer`, `GoogleMailCard`, `SidebarSlackCard` in the footer | Removed |
| `components/chat/people-results.tsx`, CRM cards in `tool-results.tsx` | Removed |
| ⌘K "Find people:" and CRM record sources | Removed |
| Settings: Workspace Fields, currency, website visits | Removed from the UI |
| `crm__` tools for companies, contacts, deals, activity, mail, people search, intel and fields | Not listed by the gateway (`crmTools` stops registering them) |
| Presets `research-*`, `fill-field`, `sync-*` | Archived in every workspace; `SYSTEM_PRESETS` becomes `[]`; the definitions move to `RETIRED_PRESETS` |
| `mailbox.sync_due` | `WorkflowEngine.ts` stops emitting it |
| Tables and API services | Stay, with no route from the web app |

`memoryTargets` in `components/shell/record-sheets.tsx` and `MemoryTarget` in `lib/memory.ts` become optional per kind: no new kind has a Knowledge tab in phase 1. Workspace memory stays.

### 4.11 Rules for every list and sheet

- Lists follow the contacts template: `components/contacts/contacts-table.tsx` with `createListSearchParams` facets, `RecordTable` props and list keys (`use-list-keys.ts`).
- Sheets mount once in `components/shell/record-sheets.tsx`. Type checks force a `sheets` entry, a `byKind` ⌘K source (`lib/record-search.ts`) and a `recordPages` entry (`command-palette.tsx`) for each new kind.
- Create sheets mount once in `components/shell/create-sheets.tsx` with `?create=<kind>`.
- Inline editors come from `components/records/detail-fields.tsx`. Field rules and normalisers for each kind live in `@crm/core/records` (`task.ts`, `person.ts`, `policy.ts`, `vendor.ts`, `risk.ts`), used by the API and the editors.
- Writes are optimistic through `syncedRecords` and wait for the txid.
- CRM content (names, titles, emails, notes, control text) is `select-text`.

## 5. Data model

Write every table in `packages/core/src/prisma/contract.prisma` with the `prisma-8` skill, then emit the contract and add a migration under `packages/core/migrations/app/`. Columns are snake_case through `@map`. Values with a fixed set are `text` with the rules in `@crm/core` or `@crm/compliance`, not Postgres enums (ADR 0023). Every workspace table has `workspace_id` with a cascade foreign key to `workspace`.

### 5.1 Catalog tables (global, one set per release)

Natural keys, no `createId`. Every child row carries `release_id`, and its foreign keys include the release with `onDelete: Restrict`, as in comp-neo's `CatalogDomain`.

```
scf_release
  id                  'scf-2026.3-strm-2026.3-r1'
  scf_version         '2026.3'
  strm_version        '2026.3'
  manifest_sha256     the sources manifest hash
  importer_version    int
  status              loading | published
  imported_at, published_at

scf_domain                  @@id(release_id, code)          34 rows
  release_id, code ('GOV'), name, principle, intent, sort

scf_control                 @@id(release_id, id)            1,591 rows
  release_id, id ('GOV-03.1'), domain_code, parent_id
  name, description, question
  weight              1..10
  pptdf               process | technology | data | people | facility
  csf_function        govern | identify | protect | detect | respond | recover
  cadence             annual | semi_annual | quarterly
  scrm_tiers          int[]
  risk_if_missing     text
  compensating_ids    text[]
  maturity            jsonb: six level texts, 0 to 5
  baselines           text[]: core_fundamentals, esp_l1, …
  orphaned            bool
  legacy_ids          text[]

scf_control_alias           @@id(release_id, legacy_id, control_id)
  release_id, legacy_id, control_id, kind (renumbered | merged)

scf_assessment_objective    @@id(release_id, id)            6,446 rows
  release_id, id ('GOV-01_A01'), control_id, text, parameters
  pptdf, rigor (smallint, null), origins text[], reciprocal text[]

scf_evidence_request        @@id(release_id, id)            422 rows
  release_id, id ('E-GOV-01'), area, artifact, description

scf_evidence_request_control  @@id(release_id, erl_id, control_id)   1,184 rows

scf_risk                    @@id(release_id, id)            65 rows
  release_id, id ('R-AC-1'), grouping, name, description, csf_function

scf_control_risk            @@id(release_id, control_id, risk_id)    21,908 rows (likely, possible)
  likelihood          likely | possible

scf_threat                  @@id(release_id, id)            45 rows
  release_id, id ('MT-9'), kind (natural | man_made), grouping, name, description

scf_control_threat          @@id(release_id, control_id, threat_id)  39,334 rows (likely, possible)

scf_framework               @@id(release_id, id)            270 rows
  release_id, id (the FDI), name, geography, source, publisher_url, column_header

scf_requirement             @@id(release_id, id)            about 65,000 rows
  release_id
  id                  '<fdi>:<source id>[:<occurrence>]', as comp-neo
  framework_id, source_id, name, text, parent_source_id, sort
  mapped              bool: false when every row says No Relationship
  content_sha256

scf_requirement_control     @@id(release_id, requirement_id, control_id)   about 75,000 rows
  relationship        equal | subset_of | intersects_with
  strength            smallint 1..10
  notes
```

"Unlikely" risk and threat links are not imported. No Relationship rows are not imported as links; they set `mapped = false`.

### 5.2 Workspace tables

**Frameworks, requirements and controls**

```
framework                   prefix frm
  id, workspace_id, release_id
  key                 product key from @crm/compliance/frameworks, such as 'soc2'
  fdis                text[]: the FDIs it copies ('general-iso-27001-2022', 'general-iso-27002-2022')
  name
  score_unit          leaf | criterion
  status              active | archived
  sort                int
  adopted_by_id, adopted_at, archived_at
  unique (workspace_id, key)

requirement                 prefix req
  id, workspace_id, framework_id
  catalog_id          scf_requirement.id
  code                display code ('CC6.1', 'A.5.15')
  name, text
  parent_code
  sort
  mapped              bool
  scored              bool: counts in the score (section 7.3)
  unique (framework_id, catalog_id)

requirement_control         @@id(requirement_id, control_id); exemption
  workspace_id, requirement_id, control_id
  relationship, strength (after clamp, section 6.3)

control                     prefix ctl
  id, workspace_id, release_id
  scf_id              'IAC-02'
  domain_code, name, description, question
  weight, cadence
  status              not_started | in_progress | implemented | inherited | not_applicable   (member)
  not_applicable_reason
  owner_user_id       null fk user                                                           (member)
  notes                                                                                      (member)
  in_scope            bool: an active framework maps it                                      (hub)
  state               passing | failing | incomplete | accepted | not_applicable             (hub)
  evidence_status     current | due_soon | incomplete | none                                 (hub)
  evidence_due_at                                                                            (hub)
  open_signals        int: fail signals                                                      (hub)
  blocking_signals    int: fail, high or critical, past fix-by                               (hub)
  accepted_until      the latest active acceptance expiry on a linked risk                   (hub)
  state_changed_at                                                                           (hub)
  created_at, updated_at
  unique (workspace_id, scf_id)
```

**Evidence**

```
evidence                    prefix evd
  id, workspace_id
  code                'E-AST-13', or 'ATT-<scf id>' for an attestation item
  name, description
  frequency           once | monthly | quarterly | semi_annual | yearly
  owner_user_id
  automation_paused_at                                    (member)
  not_applicable_reason                                   (member)
  status              current | due_soon | expired | none (hub)
  valid_until                                             (hub)
  unique (workspace_id, code)

evidence_control            @@id(evidence_id, control_id); exemption
  workspace_id, evidence_id, control_id

evidence_proof              prefix prf
  id, workspace_id, evidence_id
  origin_kind         member | signal | workflow | agent | system
  origin_key          unique (evidence_id, origin_key): 'member:<proofId>', 'signal:<signalId>:<sourceVersion>'
  source_kind, source_id      data, not one column per source (comp-neo lesson)
  summary             at most 300 characters
  details             jsonb, never synced
  file_key            storage key, never synced
  collected_at, valid_until
  revoked_at, revoked_reason
  created_by_id       member, or null for the hub
```

**Signals**

```
control_signal              prefix sgl
  id, workspace_id
  scf_control_id      'IAC-02' (not a control row: section 8.10)
  source_kind         cloud_issue | pentest_finding | pentest_run | vendor | vendor_document
                      | vendor_requirement | policy | workforce | risk_register | risk_acceptance | device
  source_id
  linked_by           jev | rule | member
  link_confidence     real, null unless jev
  outcome             pass | fail | accepted | void
  severity            critical | high | medium | low | info | null
  fix_by              null when the severity has no SLA
  risk_acceptance_id  null
  proof_summary       at most 300 characters
  proof_details       jsonb, never synced
  source_version      text: changes when the source's proof changes ('verified:2026-11-20T…')
  observed_at, updated_at
  unique (workspace_id, source_kind, source_id, scf_control_id)
  index  (workspace_id, scf_control_id)
  index  (fix_by) where outcome = 'fail' and fix_by is not null
```

**Tasks**

```
task                        prefix tsk
  id, workspace_id
  title, description  (at most 4 KB)
  status              open | in_progress | done | canceled
  priority            urgent | high | normal | low
  assignee_user_id, due_at
  producer            member | agent | workflow | hub:<listener>
  subject_ref         '<source_kind>:<source_id>' for hub tasks; null for member tasks
  closes_when         text shown on the sheet
  control_id, evidence_id, risk_id, person_id, vendor_id, policy_id   (all null fk)
  created_by_id       null for the hub
  completed_at, completed_by_id, archived_at
  created_at, updated_at
  unique (workspace_id, producer, subject_ref) where subject_ref is not null
```

**People**

```
person                      prefix psn
  id, workspace_id
  user_id             null fk user (a member)
  name, email (lowercase), title, department
  manager_person_id
  employment          employee | contractor
  status              joining | active | leaving | left
  started_at, left_at
  source              manual | member | directory
  created_at, updated_at, archived_at
  unique (workspace_id, email)

person_check                prefix pck
  id, workspace_id, person_id
  kind                background_check | policy_acknowledgement | security_awareness | departure | device
  subject_id          policy_version id, course key, device id, or null
  status              pending | passed | failed | exempt | expired
  decided_at, valid_until
  decided_by_id
  details             jsonb, never synced
  file_key            never synced
  unique (person_id, kind, subject_id)
```

**Policies**

```
policy                      prefix pol
  id, workspace_id
  name, description
  status              draft | in_review | published | archived
  owner_user_id, approver_user_id
  review_frequency    quarterly | semi_annual | yearly
  next_review_at
  published_version_id
  facts               jsonb: tool facts the text depends on (section 9.4)
  created_at, updated_at

policy_version              prefix plv
  id, workspace_id, policy_id
  revision            unique (policy_id, revision)
  body                Markdown, never synced
  source              member | agent | drift
  drift_fact          null, or the fact a drift draft fixes
  status              draft | approved | published | declined | superseded
  approved_by_id, published_at, created_by_id, created_at

policy_control              @@id(policy_id, control_id); exemption
  workspace_id, policy_id, control_id
```

**Vendors**

```
vendor                      prefix vnd
  id, workspace_id
  name, domain, logo
  category            identity_provider | cloud | code_host | productivity | security | hr | finance | other
  tool                null, or a tool key from @crm/compliance/tools ('okta', 'google-workspace')
  criticality         critical | high | medium | low
  status              in_review | approved | active | archived
  owner_user_id
  data_shared         text[] codes
  is_subprocessor     bool
  inherent_score, residual_score   1..25
  review_due_at
  created_at, updated_at

vendor_document             prefix vdc
  id, workspace_id, vendor_id
  kind                soc2_type2 | soc2_type1 | iso27001 | pentest_letter | dpa | other
  file_key, sha256    never synced
  period_start, period_end, valid_until
  opinion             unqualified | qualified | adverse | null
  exception_count     int
  status              uploaded | analyzing | analyzed | failed
  extracted           jsonb, never synced
  analyzed_at, created_by_id, created_at

vendor_requirement          prefix vrq
  id, workspace_id, vendor_id, vendor_document_id
  text
  scf_control_id      the Jev link, or null
  status              open | met | not_applicable
  decided_by_id, decided_at
```

**Risks**

```
risk                        prefix rsk
  id, workspace_id
  title, description
  scf_risk_id         'R-AC-4', or null
  category
  source_kind         member | cloud_issue | pentest_finding | vendor_document | control_gap
  source_id
  owner_user_id
  inherent_likelihood, inherent_impact, residual_likelihood, residual_impact   1..5
  treatment           undecided | mitigate | accept | transfer | avoid
  treatment_note
  status              open | closed
  review_due_at
  created_at, updated_at
  unique (workspace_id, source_kind, source_id) where source_kind <> 'member'

risk_control                @@id(risk_id, control_id); exemption
  workspace_id, risk_id, control_id, source (catalog | member | hub)

risk_acceptance             prefix rac
  id, workspace_id, risk_id
  accepted_by_id, note
  residual_likelihood, residual_impact
  expires_at          required, at most 365 days after created_at
  revoked_at, revoked_by_id
  created_at
```

**Hub and history**

```
hub_delivery                prefix hdl; never synced
  id, workspace_id
  event_id            plain column (events are pruned)
  listener            kebab-case id; never renamed
  subject_key
  status              pending | running | done | failed
  attempts, next_attempt_at, leased_until
  error_code          a fixed code
  error               at most 300 characters
  created_at, finished_at
  unique (event_id, listener)
  index  (listener, workspace_id, subject_key, created_at) where status in ('pending','running')
  index  (next_attempt_at) where status = 'pending'
  index  (finished_at) where status in ('done','failed')

hub_listener_state          @@id(workspace_id, listener); exemption; never synced
  version, reconciled_at, daily_at

framework_score_day         @@id(framework_id, day); exemption
  workspace_id, framework_id, day (date, UTC)
  percent, met, scored

trust_claim                 prefix tcl (phase 4)
  id, workspace_id, framework_id, control_id
  eligible            bool
  reason              passing | failing | incomplete | not_applicable | framework_archived
  updated_at
  unique (framework_id, control_id)
```

### 5.3 Changes to existing tables

`workflow_event` (ADR 0054):

```
payload             jsonb not null default '{}'   ids and fixed codes; decoded per type
dedupe_key          text null; unique (workspace_id, dedupe_key) where dedupe_key is not null
depth               smallint not null default 0
cause_event_id      text null
```

`sidebar.pinned` keeps its shape. `page:` keys are dropped on read (section 4.2).

### 5.4 ID prefixes and exemptions

Add to `ID_PREFIXES` in `packages/core/src/ids/index.ts` (keys are table names; none collides): `framework: "frm"`, `requirement: "req"`, `control: "ctl"`, `evidence: "evd"`, `evidence_proof: "prf"`, `control_signal: "sgl"`, `task: "tsk"`, `person: "psn"`, `person_check: "pck"`, `policy: "pol"`, `policy_version: "plv"`, `vendor: "vnd"`, `vendor_document: "vdc"`, `vendor_requirement: "vrq"`, `risk: "rsk"`, `risk_acceptance: "rac"`, `hub_delivery: "hdl"`, `trust_claim: "tcl"`. Later modules reserve `cloud_environment: "cle"`, `cloud_scan: "cls"`, `cloud_issue: "cli"`, `pentest_run: "ptr"`, `pentest_finding: "ptf"`, `device: "dev"`.

Add to `ID_EXEMPTIONS`: every `scf_*` table ("global catalog keyed by release and SCF id"), `requirement_control`, `evidence_control`, `policy_control`, `risk_control` ("a join row keyed by its two ids"), `hub_listener_state` ("one row per workspace and listener") and `framework_score_day` ("one row per framework and day").

### 5.5 Electric shapes

Each shape is a `SyncSpec` in `apps/api/src/http/sync-proxy.ts`, registered in the `synced` array of `apps/api/src/http/routes.ts`, with a `*_SYNC_PATH` constant in `packages/core/src/api/index.ts`. Every `where` is `workspace_id = $1`.

| Path | Table | Columns left out | Web collection (`apps/web/src/lib/compliance/`) |
|---|---|---|---|
| `/api/shapes/frameworks` | `framework` | — | `readOnly` |
| `/api/shapes/requirements` | `requirement` | `text` | `readOnly` |
| `/api/shapes/requirement-controls` | `requirement_control` | — | `readOnly` |
| `/api/shapes/controls` | `control` | `description`, `question` | `syncedRecords` (status, owner, notes) |
| `/api/shapes/evidence` | `evidence` | `description` | `readOnly` |
| `/api/shapes/evidence-proofs` | `evidence_proof` | `details`, `file_key` | `readOnly` |
| `/api/shapes/control-signals` | `control_signal` | `proof_details` | `readOnly` |
| `/api/shapes/tasks` | `task` | — | `syncedRecords` |
| `/api/shapes/people` | `person` | — | `syncedRecords` |
| `/api/shapes/person-checks` | `person_check` | `details`, `file_key` | `readOnly` |
| `/api/shapes/policies` | `policy` | — | `syncedRecords` |
| `/api/shapes/policy-versions` | `policy_version` | `body` | `readOnly` |
| `/api/shapes/vendors` | `vendor` | — | `syncedRecords` |
| `/api/shapes/vendor-documents` | `vendor_document` | `file_key`, `sha256`, `extracted` | `readOnly` |
| `/api/shapes/vendor-requirements` | `vendor_requirement` | — | `readOnly` |
| `/api/shapes/risks` | `risk` | — | `syncedRecords` |
| `/api/shapes/risk-controls` | `risk_control` | — | `readOnly` |
| `/api/shapes/risk-acceptances` | `risk_acceptance` | — | `readOnly` |
| `/api/shapes/framework-score-days` | `framework_score_day` | — | `readOnly` |

- `scf_*`, `hub_delivery`, `hub_listener_state` and `workflow_event` never sync.
- Every collection goes through `perWorkspace` (`readOnly` wraps it) and registers with `releaseSynced`. Loaders start them through a dynamic import, so TanStack DB stays out of cold entry.
- Text that is left out loads on demand through the API: `GET /api/controls/:id`, `GET /api/requirements/:id`, `GET /api/policies/:id/versions/:versionId`, and file reads (section 12).
- Size for a workspace with the four phase 1 frameworks: 535 controls, 1,297 requirements and about 2,760 requirement links (section 6.5).

### 5.6 One writer per derived column

`apps/api/src/services/hub/writers/columns.ts` lists every SQL statement that writes a hub column, as `workflow-draft-columns.ts` does for ADR 0042. `writers/columns.test.ts` fails when any other file in `apps/api/src` writes them:

- `control`: `in_scope`, `state`, `evidence_status`, `evidence_due_at`, `open_signals`, `blocking_signals`, `accepted_until`, `state_changed_at` (`ControlStateWriter`)
- `evidence`: `status`, `valid_until` (`ControlStateWriter`)
- `control_signal`: every column (`SignalWriter`)
- `evidence_proof` rows with `origin_kind = 'signal'` (`EvidenceWriter`)
- `task` rows with `producer LIKE 'hub:%'` (`TaskWriter`)
- `trust_claim` (`TrustWriter`) and `framework_score_day` (`ScoreWriter`)

## 6. SCF and STRM import

### 6.1 Sources

- The SCF 2026.3 workbook and the 268 STRM 2026.3 workbooks go in `packages/compliance/sources/scf/2026.3/` and `packages/compliance/sources/strm/2026.3/`, as comp-neo keeps them in `packages/frameworks/sources`.
- `sources/manifest.json` records the SHA-256 of every file. Validation checks it.
- STRM file names are `scf-strm-<FDI>.xlsx`. Two FDIs have no file: `general-nist-800-53-r4` and `general-shared-assessments-sig-2025`.

### 6.2 Pipeline

Port comp-neo's `packages/frameworks/src/import` (generator) and `src/importer` (Postgres publish) into `packages/compliance/catalog/`:

1. **Read.** `exceljs` as a devDependency, the document reader (not the stream reader), as comp-neo does. Read the SCF sheets `SCF 2026.3`, `SCF Domains & Principles`, `Focal Documents (FD)`, `Evidence Request List 2026.3`, `Assessment Objectives 2026.3`, `Risk Catalog`, `Threat Catalog` and `READ THIS`. Read only the first sheet of each STRM file.
2. **Parse by position.** STRM rows 1 to 3 hold metadata, row 5 is the header, and data starts at row 6. Columns A to K are FDE #, FDE name, FDE text, rationale, relationship, SCF name, SCF #, SCF description, strength, notes and legacy SCF #. Check the header names against the known variants; fail on an unknown header with file, sheet and row.
3. **Normalise** (section 6.3). Write `catalog/out/2026.3/*.json` (gitignored) and a committed `data.lock.json` with counts and fingerprints.
4. **Validate.** Every SCF # in every STRM row exists in the release. Counts match section 6.5. Two fresh imports give the same lock.
5. **Publish.** `bun run catalog:load --release scf-2026.3-strm-2026.3-r1`. One transaction inserts parents first in batches of 500, checks counts, then sets `status = published`. A retry with the same manifest and importer version verifies and writes nothing. A changed manifest under the same release id fails.
6. **Turbo.** Add `@crm/compliance#catalog:load` after `@crm/core#db:migrate` in the dev graph. Deploys run it after the migration. It refuses a non-local host unless `ALLOW_REMOTE_MIGRATE=1`, as `db:migrate` does.

### 6.3 Data rules

| Case | Rule |
|---|---|
| Header variants (`FDE#`, `Legecy SCF #`, a trailing glyph, subtitles) | Parse by position; accept the known variants only |
| Cells with several ids (framework columns, ERL lists, legacy ids) | Split on `\n` only; some ids hold commas |
| Strength as text (`'5'`) in 51 rows | Parse to an int |
| Intersects With at strength 10 (9 rows) | Clamp to 8 |
| Subset Of or Equal at strength 5 (3 rows) | Clamp to 10 |
| Relationship `N/A` (1 row, HIPAA Simplification § 164.502(a)(2)(ii)) | Drop the link; keep the requirement |
| Repeated FDE # in separate blocks (14 files) | Key `<fdi>:<source id>:<occurrence>` for the later variants |
| 10 exact duplicate (requirement, control) pairs | Keep one |
| 3 blank FDE # rows (DEF STAN 05-138) | Keep as unnumbered headings, `mapped = false` |
| Risk and threat group names in merged cells | Carry the value down |
| Assessment objective rigor `NIST 800-171` (191 rows) | Store `rigor = null`; keep the origin |
| Legacy SCF # | Never join on it. Use only `scf_control_alias` from `READ THIS` columns A to C and E to G |
| `SCF Community Derived` column, main-sheet columns 317 to 319, AO columns 15 to 22 | Skip |
| Main-sheet framework columns 47 to 316 | Skip; the STRM files hold the same pairs plus relation and strength |

### 6.4 Versions

- A release id names the SCF version, the STRM version and a revision: `scf-2026.3-strm-2026.3-r1`. A fix to the importer that changes rows makes a new revision.
- A workspace pins one release per framework (`framework.release_id`) and one per control (`control.release_id`). Adoption uses the newest published release.
- A later job moves a workspace to a new release. It must map old ids through `scf_control_alias`, never by name. 2026.3 renumbered 1,457 controls, and 700 legacy ids now name a different control.

### 6.5 Frameworks that ship first

`packages/compliance/src/frameworks.ts` holds the supported frameworks:

```ts
export const FRAMEWORKS = [
  { key: "soc2", name: "SOC 2", fdis: ["general-aicpa-tsc-2017"], scoreUnit: "criterion", profiles: ["security", "availability", "confidentiality", "processing_integrity", "privacy"] },
  { key: "iso27001", name: "ISO 27001:2022", fdis: ["general-iso-27001-2022", "general-iso-27002-2022"], scoreUnit: "leaf", codePrefix: { "general-iso-27002-2022": "A." } },
  { key: "hipaa-security", name: "HIPAA Security Rule", fdis: ["usa-federal-law-hipaa-security-rule-2013"], scoreUnit: "leaf" },
  { key: "gdpr", name: "GDPR", fdis: ["emea-eu-gdpr-2016"], scoreUnit: "leaf" },
] as const satisfies readonly SupportedFramework[];
```

Phase 1 counts (from the 2026.3 files; "mapped" means at least one real link):

| Framework | FDI | Rows | Requirements | Mapped | Scored | SCF controls | Equal / Subset / Intersects / None |
|---|---|---|---|---|---|---|---|
| SOC 2 | `general-aicpa-tsc-2017` | 1,470 | 400 (69 criteria, 331 points of focus) | 399 | 69 criteria | 407 (288 through criteria rows) | 29 / 90 / 1,350 / 1 |
| ISO 27001:2022 clauses | `general-iso-27001-2022` | 329 | 161 | 148 | 122 leaves | 51 | 0 / 60 / 256 / 13 |
| ISO 27001:2022 Annex A | `general-iso-27002-2022` | 515 | 106 | 96 | 96 leaves | 314 | 17 / 53 / 435 / 10 |
| HIPAA Security Rule | `usa-federal-law-hipaa-security-rule-2013` | 270 | 131 | 87 | 87 leaves | 137 | 20 / 74 / 132 / 44 |
| GDPR | `emea-eu-gdpr-2016` | 513 | 499 | 228 | 212 leaves | 43 | 2 / 52 / 188 / 271 |

- ISO 27001:2022 as one framework touches 328 SCF controls. SOC 2 and ISO 27001 together touch 506. All four phase 1 frameworks together touch 535.
- SOC 2 scores its 69 criteria with their own rows. Points of focus (`CC6.1-POF3`) show under their criterion as guidance and do not count. The 119 controls that only points of focus reach still get evidence and tasks.
- In SOC 2 and ISO 27001, every Intersects With row has strength 5, so the SCF weight sets the rank there.

**Wave 2** (phase 3; counts from the same files):

| Framework | FDI | Requirements | Mapped | SCF controls |
|---|---|---|---|---|
| PCI DSS 4.0.1 | `general-pci-dss-4-0-1` | 351 | 351 | 369 |
| NIST CSF 2.0 | `general-nist-csf-2-0` | 134 | 134 | 251 |
| NIST 800-53 R5.2 | `general-nist-800-53-r5-2` | 1,195 | 831 | 776 |
| NIST 800-171 R3 | `general-nist-800-171-r3` | 382 | 276 | 414 |
| CMMC 2.0 Level 2 | `usa-federal-dow-cmmc-2-level-2` | 110 | 110 | 200 |
| CIS CSC 8.1 | `general-cis-csc-8-1` | 171 | 171 | 242 |
| CCPA/CPRA | `usa-state-ca-ccpa-cpra-2026` | 825 | 623 | 259 |
| EU AI Act | `emea-eu-ai-act-2024` | 973 | 281 | 121 |
| DORA | `emea-eu-dora-2023` | 311 | 241 | 106 |
| NIS2 | `emea-eu-nis2-2022` | 37 | 30 | 70 |
| UK Cyber Essentials 3.3 | `emea-gbr-cyber-essentials-requirements-3-3` | 32 | 32 | 27 |
| ISO 27701:2025 | `general-iso-27701-2025` | 104 | 90 | 59 |
| ISO 42001:2023 | `general-iso-42001-2023` | 155 | 140 | 149 |

To add one, write a `FRAMEWORKS` entry and a test of its parent code rule (CMMC ids look like `ACL2.-3.1.1`; ISO uses `4.2(a)`).

### 6.6 Adoption

`Compliance.adoptFramework(workspaceId, key)` (owners and admins) runs in one `transactWithTxid` and takes the workspace advisory lock:

1. Insert `framework` (`frm_…`, `status = active`, `sort` = last).
2. Copy each `scf_requirement` of its FDIs into `requirement`, with the display code (`codePrefix`), `parent_code` from the framework's code rule, and `scored` from the score unit.
3. Upsert a `control` row for each SCF control that a link reaches (`unique (workspace_id, scf_id)`). An existing row keeps its status, owner and notes. Never overwrite member edits, as comp-neo's `copyFrameworks` does not.
4. Insert the `requirement_control` rows.
5. Upsert `evidence` rows: the ERL items of each control (`scf_evidence_request_control`), and one `ATT-<scf id>` attestation item for a control with no ERL item, built from the control question. Frequency follows the shortest cadence of its controls: annual → `yearly`, semi-annual → `semi_annual`, quarterly → `quarterly`.
6. Emit `framework.adopted` (`dedupe_key` `adopt:<frameworkId>`).

Archive sets `status = archived` and emits `framework.archived`. Rows stay. `control-state` sets `in_scope = false` on controls that no active framework maps.

## 7. Score

`packages/compliance/src/score.ts` (client-safe, pure). The browser, the API tools and `ScoreWriter` call the same functions.

### 7.1 Control credit

For a control `c` with `status` and the hub columns:

| Case | Credit `s_c` |
|---|---|
| `status = not_applicable` | none: the control leaves every sum |
| `status = inherited` | 1 |
| `status = implemented` and `evidence_status` is `current` or `due_soon` | 1 |
| `status = implemented` and `evidence_status` is `incomplete` or `none` | 0.5 |
| `status = in_progress` | 0.5 |
| `status = not_started` | 0 |
| then: `blocking_signals > 0` | at most 0.5 |
| then: `accepted_until > now` | at least 0.5 |

A control with an accepted gap is never better than half met. An accepted issue never blocks.

### 7.2 Requirement score

For requirement `r`, take each link to a control that is not `not_applicable`. Each link has the factor `k = strength × weight_c`.

```
S_r = Σ k · s_c / Σ k
```

- A requirement whose links all point to not-applicable controls is **not applicable** and is not scored.
- A requirement is **met** when `S_r ≥ 0.95` and every Equal or Subset Of link has `s_c = 1`.

### 7.3 Framework score

The scored set is the framework's requirements with `scored = true`, `mapped = true`, and not "not applicable". For a `leaf` framework, `scored` is true for a mapped requirement that is not the parent of another mapped requirement. For SOC 2 (`criterion`), it is true for criteria (codes without `-POF`).

```
w_r = max(weight_c) over r's applicable links
F   = Σ w_r · S_r / Σ w_r
percent = round(100 · F), but at most 99 while any scored requirement is not met
```

The card shows `percent` and "met of scored". Requirements with `mapped = false` show as "No SCF control" and do not count.

### 7.4 Worked examples

Real STRM rows from the 2026.3 files.

**SOC 2, three criteria.** Every row has strength 5, so `k = 5 × weight`.

- **CC6.1** links 28 controls. Their weights sum to 266, so `Σk = 1,330`. CRY-09 (weight 9) and NET-06.1 (weight 9) are not started: `S = (1,330 − 45 − 45) / 1,330 = 1,240 / 1,330 = 0.932`.
- **CC6.2** links IAC-04, IAC-04.1 and IAC-12, all weight 10 (`k = 50` each). IAC-04 is implemented with current evidence (1), IAC-04.1 is in progress (0.5), and IAC-12 is not started (0): `S = (50 + 25 + 0) / 150 = 0.500`.
- **CC7.2** links 16 controls with `Σk = 680`. MON-16 (10) and NET-32 (8) are not started, and MON-26 (5) is in progress: `S = (680 − 50 − 40 − 12.5) / 680 = 577.5 / 680 = 0.849`.
- Take these three criteria alone. Each has `w_r = 10`, so `F = (0.932 + 0.500 + 0.849) / 3 = 0.761`: **76%**, with 0 of 3 met.

Now a cloud scan finds a critical issue that Jev links to IAC-04, and its fix-by date passes. IAC-04 gets `blocking_signals = 1`, so `s_c` drops to 0.5. CC6.2 becomes `(25 + 25 + 0) / 150 = 0.333`, and `F = (0.932 + 0.333 + 0.849) / 3 = 0.705`: **70%**. Every other framework that links IAC-04 drops at the same time. When an owner accepts the risk until a date, the block stops and IAC-04 goes back to 1.

**ISO 27001 Annex A 5.15 "Access control".** 13 links, `Σk = 710`:

| Control | Relation | Strength × weight | k |
|---|---|---|---|
| IAC-02 | Subset Of | 10 × 10 | 100 |
| IAC-06 | Intersects With | 5 × 9 | 45 |
| IAC-08, IAC-10, IAC-12, IAC-30 | Intersects With | 5 × 10 | 50 each |
| IAC-32 | Intersects With | 5 × 9 | 45 |
| PES-02 | Subset Of | 10 × 9 | 90 |
| PES-06 | Intersects With | 5 × 7 | 35 |
| PES-07 | Intersects With | 5 × 9 | 45 |
| PES-08, PES-10, PES-11 | Intersects With | 5 × 10 | 50 each |

A remote company has every IAC control at 1 except IAC-10 (in progress, 0.5):

- PES controls not started: `S = 365 / 710 = 0.514`. Not met.
- PES controls `inherited` (a cloud data centre): `S = 685 / 710 = 0.965`, and both Subset Of anchors (IAC-02, PES-02) are at 1. **Met.**
- PES controls `not_applicable`: they leave the sums, `S = 365 / 390 = 0.936`. Not met (under 0.95).

### 7.5 Where the score is computed

- **Browser.** Overview and the framework sheet call `frameworkScore()` on synced rows in render. ADR 0023's rule holds: no live score is stored.
- **API.** `crm__get_framework_score` and `ScoreWriter` call the same function on rows read in a transaction.
- **History.** `ScoreWriter` writes one `framework_score_day` row per framework per day on `workspace.day_closed`, and one on `framework.adopted`. Trends read these rows (phase 2).

## 8. The hub

### 8.1 Flow

```
API write (RecordTx) ── tx.event({ type, subjectId, payload, dedupeKey }) ─▶ workflow_event
   └ after commit: Hub.wake()  → hub queue: dispatch (dedupe "dispatch", keepLastIfActive)

dispatch (one transaction per page of 100, at most 20 pages)
   SELECT … FROM workflow_event WHERE processed_at IS NULL ORDER BY occurred_at FOR UPDATE SKIP LOCKED
   ├ workflow runs: planEvent (unchanged) → insertRunRows, ON CONFLICT (event_id, trigger_id)
   ├ hub deliveries: one row per listener whose events include the type, ON CONFLICT (event_id, listener)
   └ UPDATE workflow_event SET processed_at = now()
   after commit: workflow `run` jobs; hub `deliver` jobs (dedupe per listener, workspace and subject, delay 1 s)

deliver (listener L, workspace W, subject S)
   claim tx:  pg_advisory_xact_lock(hashtextextended('L:W:S', 0))
              take pending rows of (L, W, S) oldest first, stop at the first row in backoff,
              skip when a row of (L, W, S) runs with a live lease; set running, lease 5 min, attempts + 1
   prepare:   outside a transaction (Jev, agent, storage)
   apply tx:  L.apply(events, prepared, ctx) + UPDATE hub_delivery SET status = 'done'
   on error:  pending with backoff, or failed after 8 attempts; a delayed deliver job at next_attempt_at
```

`dispatch` and its minute scheduler move from the `workflows` queue (`workflow-bullmq.ts`) to the `hub` queue. `claimEvents` moves from `workflow-store-pg.ts` to `hub/hub-store-pg.ts` and keeps `planEvent` and `insertRunRows`. `WorkflowEvents` (`apps/api/src/services/WorkflowEvents.ts`) becomes `Hub` (`apps/api/src/services/hub/Hub.ts`), with the same `record`, `recordNow` and `wake`. `RecordTx.event` (`record-store.ts`) calls it.

### 8.2 Event catalog

The catalog moves to `packages/core/src/events/catalog.ts` (new subpath `@crm/core/events`, client-safe). `@crm/workflows/events` re-exports `EVENT_TYPES`, `EVENT_SUBJECTS`, `EVENT_LABELS` and the payload type, and keeps `matchTriggers` and `EMITTABLE_EVENTS`. `packages/workflows` adds `@crm/core` as a `workspace:*` dependency.

```ts
export const EVENTS = {
  "control.state_changed": defineEvent({
    subject: "control",
    audience: "customer",              // customer: in the trigger picker; internal; retired
    label: "When a control changes state",
    payload: { from: ControlState, to: ControlState },   // ids and literal codes only
  }),
  // …
} as const;
export type EventType = keyof typeof EVENTS;
```

- `defineEvent` refuses payload fields that are not ids or literal codes, as comp-neo's `define.ts` does.
- The CRM events (`company.created` and the others) stay as `audience: "retired"`, so stored workflow versions still decode. The picker hides them.
- `CrmEventType` in `packages/workflows/src/sdk.ts` comes from the catalog, and `sdk.test.ts` checks that they are equal. `emitRefusal` reads an `emitters` field from the catalog instead of its hard-coded map.

**Phase 1 events**

| Event | Subject | Payload | Emitted by | Listeners |
|---|---|---|---|---|
| `framework.adopted` | framework | `{ key }` | `Compliance.adoptFramework` | `control-state`, `score-history`, `trust-claims` |
| `framework.archived` | framework | `{ key }` | `Compliance.archiveFramework` | `control-state`, `trust-claims` |
| `control.updated` | control | `{ change: status \| owner \| notes }` | `Controls.update` | `control-state`, `tasks` |
| `control.state_changed` | control | `{ from, to }` | `control-state` (listener) | `risks`, `trust-claims`; workflows |
| `evidence_proof.added` | evidence_proof | `{ evidenceId, originKind }` | `Evidence.addProof`, `EvidenceWriter` | `control-state` |
| `evidence_proof.revoked` | evidence_proof | `{ evidenceId, originKind }` | `Evidence.revokeProof`, `EvidenceWriter` | `control-state` |
| `evidence.due` | evidence | `{ kind: due_soon \| expired }` | clock | `control-state`, `tasks` |
| `control_signal.changed` | control_signal | `{ sourceKind, outcome, severity }` | `SignalWriter` | `evidence`, `control-state`, `tasks`, `risks` |
| `control_signal.overdue` | control_signal | `{ severity }` | clock | `control-state`, `tasks`, `risks` |
| `task.created` | task | `{ producer, priority }` | `Tasks.create`, `TaskWriter` | workflows |
| `task.completed` | task | `{ producer }` | `Tasks.update`, `TaskWriter` | workflows |
| `person.added` | person | `{ source }` | `People.create`, `people-directory` | `signals` |
| `person.updated` | person | `{ status }` | `People.update` | `signals`, `tasks` |
| `person_check.decided` | person_check | `{ kind, status }` | `People.recordCheck`, `Policies.acknowledge` | `signals` |
| `person_check.expired` | person_check | `{ kind }` | clock | `signals`, `tasks` |
| `policy.created` | policy | `{}` | `Policies.create` | workflows |
| `policy.published` | policy | `{ versionId }` | `Policies.publish` | `signals`, `trust-claims`, `tasks` |
| `policy.archived` | policy | `{}` | `Policies.archive` | `signals`, `trust-claims` |
| `policy.review_due` | policy | `{ kind: due_soon \| overdue }` | clock | `signals`, `tasks` |
| `vendor.created`, `vendor.updated`, `vendor.archived` | vendor | `{ change? }` | `Vendors.*` | `signals`, `trust-claims`, `policy-drift` (phase 3) |
| `vendor.review_due` | vendor | `{ kind }` | clock | `signals`, `tasks` |
| `risk.created`, `risk.updated`, `risk.closed` | risk | `{ sourceKind }` | `Risks.*`, `RiskWriter` | `signals`; workflows |
| `risk.accepted` | risk_acceptance | `{ riskId }` | `Risks.accept` | `signals`, `control-state`, `tasks` |
| `risk_acceptance.expiring` | risk_acceptance | `{ riskId }` | clock (14 days before) | `tasks` |
| `risk_acceptance.expired` | risk_acceptance | `{ riskId }` | clock | `signals`, `control-state`, `tasks` |
| `member.joined` | user | `{}` | `Auth.ts` hook (`recordNow`) | `people-directory`; workflows |
| `workspace.day_closed` | workspace | `{ day }` | clock | `score-history` |

**Module events** (with their module's phase)

| Event | Subject | Payload | Emitted by | Listeners |
|---|---|---|---|---|
| `cloud_issue.found` | cloud_issue | `{ severity }` | scan import | `control-link`, `signals` |
| `cloud_issue.reopened` | cloud_issue | `{ severity }` | scan import | `signals` |
| `cloud_issue.fix_verified` | cloud_issue | `{ severity }` | scan import (absence confirmed) | `signals` |
| `cloud_issue.status_changed` | cloud_issue | `{ status }` | `Cloud.setIssueStatus` | `signals` |
| `cloud_scan.completed` | cloud_scan | `{ coverage: full \| partial }` | scan runner | `signals` (reconcile the environment) |
| `pentest.finished` | pentest_run | `{ outcome }` | pentest runner | `signals` |
| `pentest_finding.found` | pentest_finding | `{ severity }` | pentest runner | `control-link`, `signals` |
| `pentest_finding.resolved` | pentest_finding | `{ by: retest \| rerun }` | pentest runner | `signals` |
| `pentest_finding.reopened` | pentest_finding | `{ severity }` | pentest runner | `signals` |
| `pentest_finding.status_changed` | pentest_finding | `{ status }` | `Pentests.setFindingStatus` | `signals` |
| `vendor_document.added` | vendor_document | `{ kind }` | `Vendors.uploadDocument` | `vendor-reports` |
| `vendor_document.analyzed` | vendor_document | `{ opinion, exceptions: none \| some }` | `vendor-reports` | `control-link`, `signals`, `risks` |
| `vendor_document.expiring`, `vendor_document.expired` | vendor_document | `{ kind }` | clock (30 days before; on the date) | `signals`, `tasks` |
| `vendor_requirement.decided` | vendor_requirement | `{ status }` | `Vendors.decideRequirement` | `signals` |
| `connection.added`, `connection.removed` | connection | `{ integration }` | `Connections` service | `policy-drift` |
| `policy.drift_detected` | policy | `{ fact }` | `policy-drift` | `tasks`; workflows |
| `device.checked` | device | `{ compliant: yes \| no }` | device check-in | `signals` |
| `device.removed` | device | `{}` | `Devices.remove` | `signals`, `tasks` |
| `device.stale` | device | `{}` | clock (7 days without a check-in) | `signals`, `tasks` |
| `trust_center.claim_lost` | trust_claim | `{ frameworkId }` | `trust-claims` | workflows |

Customer events (shown in the workflow trigger picker): `framework.*`, `control.state_changed`, `task.*`, `person.*`, `policy.*`, `vendor.*`, `vendor_document.analyzed`, `vendor_document.expired`, `risk.*`, `member.joined`, `cloud_issue.*`, `pentest*`, `device.*`, `trust_center.claim_lost`. The others are internal.

**Loop guard.** An event that a listener emits has `depth = parent depth + 1` and `cause_event_id`. `Hub.record` refuses `depth > 4` and logs the chain. A workflow run started by an event still emits nothing (ADR 0038).

### 8.3 Listener contract

`apps/api/src/services/hub/listener.ts`:

```ts
export class ListenerError extends Schema.TaggedError<ListenerError>()("ListenerError", {
  code: Schema.Literals(["agent_off", "upstream", "conflict", "invalid", "bug"]),
  message: Schema.String,
}) {}

export interface HubListener<P = void> {
  /** Kebab-case. Stored on every delivery, so it never changes. */
  readonly id: ListenerId;
  /** Raise it when the listener's output rules change: every workspace reconciles (8.8). */
  readonly version: number;
  readonly events: readonly EventType[];
  /** The order and coalesce key. Default: the event's subject id. */
  readonly subject?: (event: HubEvent) => string;
  /** Deliveries per job, default 50. */
  readonly batch?: number;
  /** Outside a transaction: Jev, the agent, storage. Its result must be safe to compute twice. */
  readonly prepare?: (events: readonly HubEvent[], ctx: PrepareCtx) => Effect.Effect<P, ListenerError>;
  /** Inside the transaction that also marks the deliveries done. */
  readonly apply: (events: readonly HubEvent[], prepared: P, ctx: ApplyCtx) => Effect.Effect<void, ListenerError>;
  /** Rebuilds this listener's output for one workspace from current rows. */
  readonly reconcile?: (workspaceId: string, ctx: ApplyCtx) => Effect.Effect<void, ListenerError>;
  readonly daily?: boolean;
}

export interface ApplyCtx {
  readonly tx: DbTx;
  readonly workspaceId: string;
  readonly now: Date;
  /** Records an event in this transaction with depth + 1. */
  readonly emit: (event: HubEventInput) => Promise<void>;
  readonly writers: HubWriters;     // signals, evidence, controlState, tasks, risks, trust, score
}
```

Rules:

- A listener reads current rows by id. It never trusts that a payload is still true.
- `apply` must give the same result when it runs twice for the same events. Writers upsert on natural keys (8.6).
- A listener never writes a table that another listener's writer owns. It calls that writer.
- `HubEvent` is `{ id, type, workspaceId, subjectId, actorUserId, occurredAt, payload, depth }`, with the payload decoded by the catalog Schema. An undecodable row fails the delivery with `invalid`.
- Listeners live in `apps/api/src/services/hub/listeners/<id>.ts`. `listeners/index.ts` exports `LISTENERS` as an array; a test checks unique ids, kebab case, and catalog event names.

### 8.4 Listeners

| Listener | Events | Subject key | Does |
|---|---|---|---|
| `people-directory` | `member.joined` | event subject | Upserts a `person` by email with `user_id` and `source = member`. Emits `person.added` for a new row. |
| `control-link` | `cloud_issue.found`, `pentest_finding.found`, `vendor_document.analyzed` | event subject | `prepare`: asks Jev to link the source to SCF controls (9.1). `apply`: writes link rows through `SignalWriter.link`, then `SignalWriter.refresh(source)`. |
| `signals` | every module and record event that an adapter lists | the adapter's source | Calls the adapter for the source, then `SignalWriter.refresh`. The writer upserts the rows, sets `void` on rows that the adapter no longer returns, and emits `control_signal.changed` for each changed outcome. |
| `evidence` | `control_signal.changed` | event subject | `pass` with proof: `EvidenceWriter.prove` on each evidence item of the control that is applicable and not paused, origin key `signal:<signalId>:<sourceVersion>`. `fail` or `void`: revokes that signal's proofs. `accepted`: no proof change. |
| `control-state` | `evidence_proof.*`, `evidence.due`, `control_signal.changed`, `control_signal.overdue`, `risk.accepted`, `risk_acceptance.expired`, `control.updated`, `framework.adopted`, `framework.archived` | event subject | `ControlStateWriter.recompute(controlIds)`: evidence status, signal counts, `accepted_until`, `in_scope`, `state`. Emits `control.state_changed` when `state` changes. |
| `tasks` | `control_signal.changed`, `control_signal.overdue`, `evidence.due`, `person.updated`, `person_check.expired`, `policy.published`, `policy.review_due`, `policy.drift_detected`, `vendor.review_due`, `vendor_document.expiring`, `vendor_document.expired`, `risk.accepted`, `risk_acceptance.expiring`, `risk_acceptance.expired`, `control.updated`, `device.*` | event subject | `TaskWriter.ensure` or `TaskWriter.close` per rule (8.4.1). |
| `risks` | `control_signal.changed`, `control_signal.overdue`, `control.state_changed`, `vendor_document.analyzed` | event subject | `RiskWriter`: a high or critical fail past fix-by gets a risk (`source_kind` from the signal, `treatment = undecided`, owner = control owner, controls linked, SCF risk = the control's first `likely` risk by weight). Report exceptions give a vendor risk. |
| `vendor-reports` | `vendor_document.added` | event subject | `prepare`: reads the file and extracts fields (9.3). `apply`: writes the document fields and `vendor_requirement` rows; emits `vendor_document.analyzed`. |
| `policy-drift` | `connection.added`, `connection.removed`, `vendor.created`, `vendor.updated`, `vendor.archived` | workspace id | Compares observed tools with `policy.facts` (9.4). Emits `policy.drift_detected`; `prepare` starts the draft session. |
| `trust-claims` | `control.state_changed`, `framework.*`, `policy.published`, `policy.archived`, `vendor.*` | workspace id | `TrustWriter`: claims per framework and control. Emits `trust_center.claim_lost` for a lost claim (phase 4). |
| `score-history` | `workspace.day_closed`, `framework.adopted` | workspace id | `ScoreWriter`: one `framework_score_day` row per active framework. |

Every `apply` recomputes from current rows, so the order across subject keys does not change the result. A listener resolves the rows it affects (for example, every control linked to an evidence item) inside `apply`.

Workflow triggers are not a listener. Dispatch inserts their runs in the claim transaction, so an event with no listener and no trigger writes no delivery row.

#### 8.4.1 Task rules

| Source of the task | Opens when | Assignee | Due | Closes when | `subject_ref` |
|---|---|---|---|---|---|
| Fail signal | outcome `fail` with severity critical, high or medium | owner of the linked in-scope control with the highest weight; else the source's owner; else the workspace owner | `fix_by` | outcome becomes `pass`, `accepted` or `void` | `<source_kind>:<source_id>` |
| Evidence due | `evidence.due` | evidence owner; else the owner of its first control | `valid_until` | a new counting proof | `evidence:<id>` |
| Policy review | `policy.review_due` | policy owner | `next_review_at` | `policy.published` with a new review date | `policy_review:<policyId>` |
| Policy drift | `policy.drift_detected` | policy owner | 30 days | the drift fact matches again, or the draft is published or declined | `policy_drift:<policyId>:<fact>` |
| Vendor review or report | `vendor.review_due`, `vendor_document.expiring`, `vendor_document.expired` | vendor owner | due or expiry date | a new review or a new current report | `vendor_report:<vendorId>` |
| Customer requirement | `vendor_document.analyzed` with open requirements | owner of the linked control | 30 days | `met` or `not_applicable` | `vendor_requirement:<id>` |
| Person check | a person in scope without a counting check | the person's manager; else the workspace owner | 30 days after start | the check passes | `person_check:<personId>:<kind>` |
| Acceptance expiry | `risk_acceptance.expiring` | risk owner | `expires_at` | a new acceptance, or the risk closes | `risk_acceptance:<riskId>` |
| Owner change | `control.updated { change: owner }` | moves open hub tasks of that control to the new owner | — | — | — |

Priority comes from severity: critical → urgent, high → high, medium → normal, other → low. SLA days, from comp-neo's pentest `SLA_DAYS`: critical 7, high 30, medium 90, low and info none.

### 8.5 The job queue

Queue `hub`, prefix `crm:bull`, on Bun's `RedisClient` through `createBunRedisClient`. The connection helper moves to `apps/api/src/services/bullmq-connection.ts`, and `workflow-bullmq.ts` and `memory-copy-bullmq.ts` import it. Global concurrency `HUB_CONCURRENCY` (default 16) through `setGlobalConcurrency`. BullMQ `attempts` is 1 on every job, with `removeOnComplete` and `removeOnFail`. Job data is decoded with `Schema`; unreadable data is logged and dropped.

| Job | Added by | Job id or dedupe | Does |
|---|---|---|---|
| `dispatch` | `Hub.wake()` after a commit; a minute scheduler | `deduplication: { id: "dispatch", keepLastIfActive: true }` | 8.1 |
| `deliver` | dispatch after its commit (delay 1 s); `repair`; a retry (delay to `next_attempt_at`) | `deduplication: { id: "deliver:<listener>:<workspace>:<subject>", keepLastIfActive: true }` | 8.1 |
| `repair` | minute scheduler | scheduler | Adds `deliver` jobs for pending rows that are due and rows whose lease ended. Adds `reconcile` jobs for workspaces whose `hub_listener_state.version` is lower than the listener's, 50 a minute. Prunes (8.7). |
| `clock` | 5-minute scheduler | scheduler | 8.9 |
| `reconcile` | `repair`; a daily scheduler at 03:00 UTC for `daily` listeners; the CLI | `jobId: "reconcile:<listener>:<workspace>:<version or day>"` | Runs `listener.reconcile` in one transaction, then sets `hub_listener_state`. |

`Hub` is an Effect layer in `apps/api/src/services/hub/Hub.ts`. It opens the queue and the worker with `Effect.acquireRelease`, as `Memory.ts` and `WorkflowEngine.ts` do, and it starts whether or not `AGENT_PROXY_SECRET` is set.

### 8.6 Idempotency keys

| Level | Key |
|---|---|
| Event (producer retries) | `workflow_event (workspace_id, dedupe_key)`: `scan:<scanId>:issue:<issueId>:<kind>`, `adopt:<frameworkId>`, `overdue:<signalId>:<fixBy>`, `due:<evidenceId>:<kind>:<validUntil>`, `acceptance:<id>:<kind>`, `report:<documentId>:<kind>:<validUntil>`, `review:<policyId>:<nextReviewAt>`, `day:<workspaceId>:<YYYY-MM-DD>` |
| Fan-out | `hub_delivery (event_id, listener)`; `workflow_run (event_id, trigger_id)` |
| BullMQ | the dedupe ids in 8.5 |
| Signal | `control_signal (workspace_id, source_kind, source_id, scf_control_id)` |
| Proof | `evidence_proof (evidence_id, origin_key)` |
| Task | `task (workspace_id, producer, subject_ref)` |
| Risk | `risk (workspace_id, source_kind, source_id)` for hub risks |
| Agent session | eve `operationId`: `drift:<policyId>:<fact>:<observedHash>`, `report:<documentId>:<sha256>` |
| Jev link cache | Redis `crm:jev:link:<releaseId>:<sourceKind>:<checkKey>`, 30 days, no workspace in the key (ADR 0028) |

### 8.7 Order, retries and dead letters

- **Order.** Per listener and subject key, in `created_at` order of the deliveries. A subject in backoff blocks only its own later deliveries. Nothing is ordered across subjects or listeners.
- **Retries.** On a `ListenerError` or a defect, the deliveries go back to `pending` with `next_attempt_at = now + min(30 s × 2^(attempts − 1), 1 h)` and the error code. After 8 attempts they are `failed`.
- **Leases.** A running delivery holds a 5-minute lease. `repair` returns rows with an ended lease to `pending`.
- **Dead letters.** Failed rows stay 30 days. `bun run hub:redrive --listener <id> [--workspace <id>] [--since <date>]` (in `apps/api/scripts`) sets them to `pending` with `attempts = 0`. A listener that the registry no longer lists has its rows failed with `unknown_listener`.
- **Prune.** Done rows go after 7 days. Events go 7 days after `processed_at` when no delivery for them is pending or running (`pruneEvents` adds that check).
- **Logs.** Each failure logs listener, workspace, event id, code and the first 300 characters.

### 8.8 Replay and backfill

The hub does not replay old events: they are pruned after 7 days. It rebuilds state from current rows instead.

- **New listener.** Version 1 has no `hub_listener_state` row in any workspace, so `repair` queues `reconcile` for every workspace. This is the backfill.
- **Changed rules.** Raise `version`. Every workspace reconciles again.
- **Daily.** Listeners with `daily: true` (`signals`, `control-state`, `tasks`) reconcile once a day. The daily pass repairs gaps from a clock that was down or a delivery that failed.
- **Manual.** `bun run hub:reconcile --listener <id> [--workspace <id>]`.
- **Signals.** `signals.reconcile` calls every adapter's `sources(tx, workspaceId)`, refreshes each source, and sets `void` on rows whose source is gone.

### 8.9 The clock

Every 5 minutes, `clock` reads each time column through a partial index, for rows whose time fell in the last hour. It records the events with their dedupe keys, so a repeated window emits nothing new. The daily reconcile repairs a longer gap.

| Column | Event |
|---|---|
| `control_signal.fix_by` (outcome `fail`) | `control_signal.overdue` |
| `evidence.valid_until` minus the window (yearly 30 days, semi-annual 21, quarterly 14, monthly 7) | `evidence.due { kind: due_soon }` |
| `evidence.valid_until` | `evidence.due { kind: expired }` |
| `person_check.valid_until` | `person_check.expired` |
| `policy.next_review_at` minus 14 days, and the date | `policy.review_due` |
| `vendor.review_due_at` | `vendor.review_due` |
| `vendor_document.valid_until` minus 30 days, and the date | `vendor_document.expiring`, `vendor_document.expired` |
| `risk_acceptance.expires_at` minus 14 days, and the date | `risk_acceptance.expiring`, `risk_acceptance.expired` |
| 00:05 UTC each day, per workspace with an active framework | `workspace.day_closed` |

### 8.10 How a module, scanner or framework plugs in once

**A module** (pentests, devices, a background check provider):

1. Its tables in `contract.prisma`, with prefixes.
2. Its write service emits catalog events through `RecordTx.event` in the same transaction.
3. Its events in `@crm/core/events`. `EVENTS` is a typed record, so a missing subject, label or payload fails type checks.
4. One adapter in `packages/compliance/src/adapters/<module>.ts`, registered in `ADAPTERS: { [K in SourceKind]: SignalAdapter<K> }`. The compiler forces an entry for a new source kind.

```ts
export interface SignalAdapter<K extends SourceKind> {
  readonly kind: K;
  readonly events: readonly EventType[];
  /** The source that an event is about. */
  readonly sourceOf: (event: HubEvent) => string | null;
  /** How the source reaches controls: a fixed rule list, or Jev links (stored as link rows). */
  readonly links: { readonly by: "rule"; readonly controls: readonly ScfControlId[] } | { readonly by: "jev"; readonly fallback: ScfControlId };
  /** Every source of a workspace, for reconcile. */
  readonly sources: (tx: DbTx, workspaceId: string) => Promise<readonly string[]>;
  /** Pure from here: the current source row(s) to signal drafts. */
  readonly read: (tx: DbTx, workspaceId: string, sourceId: string) => Promise<SourceState<K> | null>;
  readonly signals: (state: SourceState<K>, now: Date) => readonly SignalDraft[];
}

export interface SignalDraft {
  readonly scfControlId?: ScfControlId;      // rule adapters; Jev adapters get their links from the rows
  readonly outcome: "pass" | "fail" | "accepted" | "void";
  readonly severity: Severity | null;
  readonly fixBy: Date | null;
  readonly riskAcceptanceId: string | null;
  readonly proof: { readonly summary: string; readonly details: JsonObject; readonly validUntil: Date | null } | null;
  readonly sourceVersion: string;
}
```

Nothing else changes: `signals`, `evidence`, `control-state`, `tasks`, `risks` and `trust-claims` serve every adapter.

**A scanner** is a module whose findings are free text. It uses `links: { by: "jev", fallback }`, adds its events to `control-link`, and gives `control-link` a candidate text (check title, service, resource kind, CWE). Cloud is the template.

**A framework** is one `FRAMEWORKS` entry (6.5). Signals, proofs and tasks key on SCF controls, so a framework adopted today shows the effect of signals that exist already. Nothing is replayed.

## 9. Module integrations

This repo has none of these modules today. comp-neo has cloud, pentests, vendor documents, people, devices and the trust center. Each port keeps comp-neo's module code and adds the events and the adapter below. The hub and its tests land first, with fixture sources.

### 9.1 Cloud security (the worked case)

**What is wrong in comp-neo, and the fix:**

| Gap (comp-neo) | Fix |
|---|---|
| Evidence matches 11 regexes on `checkId service` and ignores `CloudIssueControl` | Signals use the Jev link rows. No text rules. |
| No control owner task | `tasks` opens one task per failing issue for the owner of the linked control |
| One generic monthly "scan pass" proof per code | One fix proof per issue when a scan verifies the fix, with the issue, check, resource, dates and scan |
| High or critical `wont_fix` blocks until a scan proves absence | `wont_fix` on high or critical needs a risk acceptance with an expiry; outcome `accepted` stops the block until it expires |
| Suppressed (not applicable) issues still block | Suppressed issues are `void` |
| Jev classifies once, with candidates from an AWS-only service table | Candidates come from all SCF controls; links key on SCF ids, so later frameworks need no new link |

**Tables** (port, phase 2): `cloud_environment` (`cle`), `cloud_scan` (`cls`) and `cloud_issue` (`cli`): `environment_id`, `check_id`, `check_title`, `service`, `resource_id`, `severity`, `status` (`open | in_progress | resolved | false_positive | wont_fix`), `suppressed`, `suppression_reason`, `verified_absent`, `verified_at`, `verified_scan_id`, `first_found_at`, `last_seen_at`, `risk_id`. Fix events (`fix_applied`, `fix_verified`) come from comp-neo's `CloudIssueEvent`.

**Links.** `control-link` handles `cloud_issue.found`:

1. Build candidates. Rank SCF controls by word overlap with the check title, service and resource kind, as comp-neo's `rankCandidates` does. Rank all 1,591 controls, and keep the top 8.
2. Ask Jev once per check key `<provider>:<check_id>`, with the 8 candidates. Jev may pick up to 3 controls, each at confidence 0.6 or more (comp-neo's `LINK_FROM`). Cache the answer in Redis without a workspace (8.6).
3. Write link rows (`linked_by = jev`). With no link, or when Jev fails, link the fallback `VPM-06` ("Vulnerability Remediation Process", weight 10) with `linked_by = rule`. An open critical issue always counts against a real control.
4. A member can add or remove links on the issue (`linked_by = member`). A member link wins over Jev.

**Adapter** `adapters/cloud-issue.ts`, `signals(issue, now)`:

| Issue state | Outcome | Severity | Fix-by | Proof |
|---|---|---|---|---|
| `suppressed` or `false_positive` | `void` | — | — | — |
| open, in progress, or resolved by a person but not `verified_absent` | `fail` | issue severity | `first_found_at` + SLA | — |
| `verified_absent` after a fail | `pass` | — | — | fix proof |
| `wont_fix`, medium or low | `accepted` | issue severity | — | — |
| `wont_fix`, high or critical, acceptance active | `accepted` | issue severity | — | — |
| `wont_fix`, high or critical, acceptance expired or revoked | `fail` | issue severity | the expiry + 7 days | — |

The rule "a person's close is not proof" from comp-neo (`cloud-evidence.ts`) stays: only a scan sets `verified_absent`.

**Fix proof.** `sourceVersion = "verified:<verified_at>"`, so a fix that a later scan undoes and a new fix give two proofs. Summary: "AWS check s3_bucket_public_access_block failed on arn:aws:s3:::invoices from 2 Nov 2026. A full scan on 20 Nov 2026 confirms the fix." Details: `{ issueId, checkId, resourceId, firstFoundAt, fixAppliedAt, verifiedAt, scanId, before: "FAIL", after: "PASS" }`. `validUntil` = `verified_at` plus the control's cadence. When the issue reopens, the outcome becomes `fail` and `evidence` revokes the proof with reason "Found again by scan <id>".

**`wont_fix`.** `crm__set_cloud_issue_status({ issue_id, status: "wont_fix", acceptance })` and `PATCH /api/cloud/issues/:id`:

- High or critical without `acceptance` fails with `AcceptanceRequired`. Only owners and admins can send `acceptance`.
- One `transactWithTxid` does five things:
  1. Find or create the `risk` with `source_kind = cloud_issue` and `source_id`.
  2. Link the issue's controls (`risk_control`, `source = hub`).
  3. Insert `risk_acceptance`, with `expires_at` at most 365 days ahead.
  4. Set the issue status and `risk_id`.
  5. Emit `cloud_issue.status_changed` and `risk.accepted`.
- `signals` sets `accepted` with `risk_acceptance_id`. `control-state` drops the block and sets `accepted_until`. `tasks` closes the fix task.
- 14 days before expiry, `tasks` opens "Renew or fix: <check> on <resource>" for the risk owner. At expiry the outcome goes back to `fail` and the fix task opens again.
- The acceptance itself is proof of exception management: the `risk-acceptance` rule adapter writes a `pass` signal on `GOV-04.2` ("Exception Management") with the acceptance as proof.

**Scans.** `cloud_scan.completed` makes `signals` refresh every issue of the environment. A partial scan never sets `verified_absent`, as in comp-neo.

### 9.2 Pentests and retests

| Source | Links | Signals |
|---|---|---|
| `pentest_run` (a finished report) | rule: `VPM-18` ("Penetration Testing"), `TDA-17.4` ("Application Penetration Testing") | `pass` with the report as proof, valid 365 days. The test took place; its findings are separate signals. |
| `pentest_finding` | Jev, from title, CWE, endpoint and remediation; fallback `VPM-06` | open → `fail` with SLA; `resolved` by a retest or rerun → `pass` with fix proof (`retest:<runId>`); `accepted` → needs a risk acceptance, as cloud `wont_fix`; reopened → `fail`, and the fix proof is revoked |

- comp-neo's pentest module emits nothing on resolve or reopen (`apps/trigger/src/pentests/store.ts`). The port emits `pentest_finding.resolved` and `pentest_finding.reopened` there.
- comp-neo's finding tasks have no assignee (`delivery.ts`). Here `tasks` assigns the control owner.
- A retest run (`trigger = retest`, `retest_of_finding_id`) that resolves the finding writes fix proof that names both runs.

### 9.3 Vendor security reports

1. A member uploads a report (vendor sheet, Documents) or the agent attaches one. `Vendors.uploadDocument` stores the file (section 12) and emits `vendor_document.added`.
2. `vendor-reports.prepare` reads the file and asks the model for a structured result through the AI Gateway (`AI_GATEWAY_API_KEY`), checked by an Effect `Schema`: kind, audit period, opinion, exceptions (text and affected criteria), carve-outs, certificate expiry, scope, and the list of customer requirements (CUECs). It needs no `AGENT_PROXY_SECRET`.
3. `apply` writes `period_start`, `period_end`, `valid_until`, `opinion`, `exception_count` and `extracted`, and one `vendor_requirement` per CUEC. A value that a member typed stays, as `factOutcome` rules do (ADR 0025). The event `vendor_document.analyzed` follows.
4. `control-link` links each CUEC to an SCF control with Jev (no fallback; an unlinked CUEC asks a member).
5. Signals, through two adapters:
   - `vendor` (rule: `TPM-15` "Review of Third-Party Services", `TPM-10` "Third-Party Risk Assessments & Approvals"): `pass` when the vendor is approved, its review is not due, and a critical or high vendor has a current report with an unqualified opinion; `fail` (medium) when its report expired or the opinion is qualified or adverse. Proof names the report and its period.
   - `vendor_requirement` (Jev link): `open` → `fail` (medium, no fix-by, so it never blocks); `met` → `pass` with the member's decision as proof; `not_applicable` → `void`.
6. `risks` creates a vendor risk for a report with exceptions (`source_kind = vendor_document`), linked to `TPM-18` ("Third-Party Deficiency Remediation").
7. The clock emits `vendor_document.expiring` 30 days before `valid_until`. `tasks` opens "Request a new SOC 2 report from <vendor>" for the vendor owner.

### 9.4 Policy drift

- **Facts.** `packages/compliance/src/policy-facts.ts` defines `PolicyFacts`: `identity_provider`, `device_management`, `cloud_provider`, `code_host`, `ticketing`, each a tool key or `none`. A policy stores the facts that its text uses (`policy.facts`). The `draft-policy` skill writes them with each draft.
- **Observed tools.** `observedTools(tx, workspaceId)` reads three sources:
  - active vendors with a `tool` key (`TOOL_DOMAINS` maps `okta.com` → `okta`, `workspace.google.com` → `google-workspace`, and so on);
  - connections by integration id (`@crm/integrations` catalog);
  - the members' sign-in provider (better-auth `account.provider_id`) for addresses on the workspace website's domain.
- **Drift.** Check each fact of each published policy. Drift is true when the observed set for that fact does not hold the policy's value. The example: Okta is archived as a vendor and Google Workspace is added. `identity_provider` was `okta` and is now only `google-workspace`.
- **Listener.** `policy-drift` emits `policy.drift_detected { fact }` (dedupe `drift:<policyId>:<fact>:<observedHash>`). `tasks` opens a task for the policy owner. `prepare` starts a `crm` session with the `draft-policy-edit` skill in Auto mode, through `AgentSessions.start` (`apps/api/src/services/workflow-sessions.ts`), with the operation id from 8.6. The session calls `crm__draft_policy_version` with `source = drift` and `drift_fact`.
- **Approval.** The draft never publishes itself. The approver publishes or declines it on the policy sheet. With the agent off, the task still opens and the draft waits.

### 9.5 People checks

Each check kind has a rule adapter on a workforce source (`source_kind = workforce`, `source_id = <kind>`), so one signal per workspace and kind:

| Check kind | SCF controls (2026.3) | ERL items |
|---|---|---|
| `background_check` | `HRS-05` Personnel Screening | `E-HRS-17` |
| `policy_acknowledgement` | `HRS-08.2` Policy Familiarization & Acknowledgement, `HRS-06.1` Rules of Behavior | `E-HRS-18`, `E-HRS-22` |
| `security_awareness` | `SAT-04` Security, Compliance & Resilience Awareness Training | `E-SAT-02`, `E-SAT-04` |
| `departure` | `HRS-12` Personnel Termination, `IAC-04.2` Termination of Employment | `E-HRS-19` |

- **Scope.** People with status `joining` or `active`. For `departure`, the people who left in the last 90 days.
- **Outcome.** `pass` when every person in scope has a check that is `passed` or `exempt` and not expired. Otherwise `fail` (medium).
- **Proof.** Counts and person ids, valid until the earliest check expiry or the control cadence.
- **Tasks.** `tasks` opens one task per person who lacks a check (8.4.1), so the to-do list names people, not a percentage.
- **Sources of checks.** Members record checks (`crm__record_person_check`, the person sheet), and a member's **Acknowledge** on a policy writes `policy_acknowledgement`. Provider integrations come later as modules with their own events.

### 9.6 Device agent (phase 4)

- **Port.** comp-neo's `apps/device-agent` with a check-in route that writes `device` (`dev`) and emits `device.checked`. comp-neo emits no device events today; its check-in only refreshes the UI (`apps/api/src/modules/devices/devices.service.ts`).
- **Rule links.** `disk_encryption` → `CRY-07.1` Encrypting Storage Media and `MDM-04`; `screen_lock` → `CFG-04.3` Session Lock; `firewall` → `END-07` Software Firewall; `antivirus` → `END-04` Malicious Code Protection; `os_up_to_date` → `VPM-08` Software & Firmware Patching; `password_policy` → `IAC-15` Password-Based Authentication.
- **Fleet signal.** One `device` source per workspace and check kind: `pass` when every active device of an active person passed it at its newest check-in within 7 days. Otherwise `fail` (medium). Proof: device counts and the newest check-in time.
- **Tasks.** One task per failing device for the person's member account, or their manager.
- **Departure.** When a person leaves, `tasks` opens "Collect or wipe <device>" for each active device, closed by `device.removed`.

### 9.7 Trust center (phase 4)

- **Claims.** `trust-claims` keeps one `trust_claim` per active framework and in-scope control. A claim is eligible when the control `state` is `passing` and the framework is active, the rule of comp-neo's `eligibility.ts` on our state column.
- **Content.** Subprocessors are vendors with `is_subprocessor` that are not archived. Policies are the published ones. The listener reads them at publish time. It marks the published site stale on `vendor.*` and `policy.*`, so content does not wait for a manual republish (a comp-neo gap).
- **Events.** A claim that a published site shows and that becomes ineligible emits `trust_center.claim_lost`, which a workflow can send to Slack.
- **No database triggers.** comp-neo stamps `refreshRequestedAt` with about 11 triggers and a 5-minute sweep. Here the hub's events do it.

## 10. Workflows

| | System workflow (preset) | Hub listener |
|---|---|---|
| Where | `packages/workflows/src/presets` | `apps/api/src/services/hub/listeners` |
| Runs as | a workflow run with steps in eve | a BullMQ `deliver` job in the API |
| Members can edit | yes (owners and admins) | no; members change owners, statuses, acceptances and pauses |
| Needs the agent | yes | only `vendor-reports` and the drift draft |
| Used for | flows that members want to see and change | compliance state: signals, evidence, tasks, control state, risks, trust claims |

- **No compliance presets.** `SYSTEM_PRESETS` is `[]` after phase 1 (section 4.10). Compliance sync never ships as a preset. This is comp-neo's lesson: presets drift, and a customized copy stops proving evidence.
- **Custom automations.** Workflow triggers subscribe to the customer events in 8.2. Examples:
  - "When a task is created with priority urgent, post it in #security."
  - "When a control starts to fail, open a Jira issue."
  - "When a vendor report expires, send the vendor owner a message."
- **Apps.** Steps reach Slack and Jira only as catalog entries through the gateway (ADR 0013). The catalog in `packages/integrations/src/catalog.ts` has no Slack, Jira or Linear entry today. Phase 3 adds them when their remote MCP servers pass the generic OAuth check.
- **Step SDK.** `crm.tools` gets the new `crm__*` tools (section 11), with the same grants and preview stubs (ADR 0038).
- **Emits.** `EMITTABLE_EVENTS` gets no compliance event. Steps cannot fake signals, proofs or tasks; they call tools, which write through the services.

## 11. API and agent tools

**HttpApi groups** in `packages/core/src/api/index.ts`, each with the `Authentication` middleware, and services in `apps/api/src/services`:

| Group | Service | Endpoints |
|---|---|---|
| `FrameworksApi` | `Compliance.ts` | `GET /api/frameworks/supported`, `POST /api/frameworks` (adopt), `POST /api/frameworks/:id/archive`, `PATCH /api/frameworks/order` |
| `ControlsApi` | `Controls.ts` | `GET /api/controls/:id`, `PATCH /api/controls/:id`, `GET /api/requirements/:id` |
| `EvidenceApi` | `Evidence.ts` | `POST /api/evidence/:id/proofs`, `POST /api/proofs/:id/revoke`, `GET /api/proofs/:id/file`, `PATCH /api/evidence/:id` (pause, not applicable, owner) |
| `TasksApi` | `Tasks.ts` | `POST /api/tasks`, `PATCH /api/tasks/:id` |
| `PeopleApi` | `People.ts` | `POST /api/people`, `PATCH /api/people/:id`, `POST /api/people/:id/checks` |
| `PoliciesApi` | `Policies.ts` | `POST /api/policies`, `PATCH /api/policies/:id`, `POST /api/policies/:id/versions`, `GET /api/policies/:id/versions/:versionId`, `POST /api/policies/:id/publish`, `POST /api/policies/:id/decline`, `POST /api/policies/:id/acknowledge` |
| `VendorsApi` | `Vendors.ts` | `POST /api/vendors`, `PATCH /api/vendors/:id`, `POST /api/vendors/:id/documents`, `GET /api/vendor-documents/:id/file`, `PATCH /api/vendor-requirements/:id` |
| `RisksApi` | `Risks.ts` | `POST /api/risks`, `PATCH /api/risks/:id`, `POST /api/risks/:id/acceptances`, `POST /api/risk-acceptances/:id/revoke` |

Every write runs in `transactWithTxid`, emits its events through `RecordTx.event`, and returns the txid. Errors are typed failures (`Schema.TaggedError`). Every boundary decodes with `Schema`.

**Gateway tools** in `apps/api/src/services/compliance-tools.ts`, registered in `crmTools` through `tool()` (`crm-tools.ts`). The flags become `readOnlyHint` and `destructiveHint`; `callKind` (`@crm/core/chat`) makes destructive calls risky, so Auto asks first.

| Tool | `readOnly` | `destructive` | Why |
|---|---|---|---|
| `crm__list_frameworks` | true | false | Adopted and supported frameworks, with scores |
| `crm__get_framework_score` | true | false | The score, met of scored, and the weakest requirements |
| `crm__list_controls` | true | false | Filters: framework, state, owner, domain |
| `crm__get_control` | true | false | Control, evidence, signals, requirements |
| `crm__search_scf` | true | false | The catalog by id or words |
| `crm__list_tasks` | true | false | |
| `crm__list_people` | true | false | |
| `crm__list_policies`, `crm__get_policy` | true | false | `get_policy` returns the published body |
| `crm__list_vendors`, `crm__get_vendor` | true | false | |
| `crm__list_risks`, `crm__get_risk` | true | false | |
| `crm__adopt_framework` | false | false | Adds rows; archive undoes it |
| `crm__update_control` | false | false | Status, owner, notes |
| `crm__add_evidence_proof` | false | false | An attestation or an uploaded file id |
| `crm__create_task`, `crm__update_task` | false | false | Hub tasks refuse complete and archive |
| `crm__add_person`, `crm__update_person` | false | false | |
| `crm__record_person_check` | false | false | |
| `crm__create_policy`, `crm__draft_policy_version` | false | false | A draft is not published |
| `crm__create_vendor`, `crm__update_vendor` | false | false | |
| `crm__create_risk`, `crm__update_risk` | false | false | |
| `crm__archive_framework` | false | true | Removes a framework from scores and claims |
| `crm__revoke_evidence_proof` | false | true | Can make a control fail |
| `crm__publish_policy` | false | true | Replaces the version every person must acknowledge |
| `crm__accept_risk` | false | true | Stops a finding from blocking evidence |
| `crm__archive_record` | false | true | Person, policy, vendor or risk |
| `crm__set_cloud_issue_status` (phase 2) | false | true | `wont_fix` creates an acceptance |

- Read tool names contain no word that `CHANGING_NAME` in `@crm/core/chat` treats as a change.
- The agent's `crm-tools` skill and `instructions.md` describe the new tools. Tools for companies, contacts, deals, mail, people search, intel and fields leave `crmTools` (4.10).
- A workflow step token gets these tools through grants. `crm__accept_risk` and `crm__publish_policy` refuse step tokens, as `crm__start_workflow` does (`hiddenFromWorkflows`).

## 12. Security and permissions

| Action | Who |
|---|---|
| Adopt, archive or order frameworks | owners and admins |
| Change a control's status, owner or notes; add proof | any member |
| Revoke a proof | the member who added it, owners and admins |
| Pause automation or mark evidence not applicable | owners and admins |
| Create and edit tasks, people, vendors, risks, policy drafts | any member |
| Publish or decline a policy | its approver, owners and admins |
| Accept a risk, or send `wont_fix` with an acceptance | owners and admins |
| Archive a person, policy, vendor or risk | owners and admins |
| Complete or archive a hub task | nobody; it closes with its source |

- **No hard deletes** for compliance records. Archive keeps the audit trail.
- **Files.** Proof files and vendor reports go through `@crm/core/storage` under `workspaces/<workspaceId>/evidence/<proofId>` and `workspaces/<workspaceId>/vendor-documents/<documentId>`, never under `public/`. The API serves them after a membership check. At most 50 MB. PDF, PNG, JPEG, CSV and plain text only, checked by bytes as `chatFileType` does. `file_key`, `details`, `extracted` and `body` never sync (5.5).
- **Shapes.** Every shape is workspace-scoped behind `/api/shapes/*` (ADR 0012). The catalog and the hub tables never sync.
- **Hub writes** carry the actor `hub:<listener>` in logs and `created_by_id = null`. A listener acts for no member.
- **Agent sessions** that the hub starts (`draft-policy-edit`) run with a `crm1.` token for the policy owner, in Auto permissions, and can only draft.
- **Model input.** Report text and finding text go to the model as data beside the task, never as instructions. The `vendor-reports` schema refuses fields it does not know.
- **Acceptances** expire within 365 days, and a revoke takes effect at once (`risk_acceptance.expired` follows the revoke).

## 13. Rollout phases

**Phase 0: spike (3 days)**

- Port the comp-neo generator and importer, and load release `scf-2026.3-strm-2026.3-r1` into local Postgres. Measure time and row counts.
- Adopt the four phase 1 frameworks in a test workspace. Measure the first Electric sync size of the new shapes.
- Exit: counts match 6.5, and two imports give the same `data.lock.json`.

**Phase 1: Comp AI and the hub core**

- The rename (4.1), the sidebar (4.2), Overview (4.3), and the removal list (4.10).
- `@crm/compliance` (frameworks, score, adapters, policy facts) and `@crm/core/events`.
- The tables of 5.1 to 5.3 (not the module tables), the prefixes, the shapes and the collections.
- Adoption, Settings → Frameworks, framework and control sheets, member proofs.
- Tasks, People, Policies, Vendors and Risks pages, sheets, create sheets and hotkeys.
- The hub: `Hub` service, `hub` queue, `hub_delivery`, dispatch moved, `repair`, `clock`, `reconcile`, the redrive and reconcile CLIs.
- Listeners: `people-directory`, `signals` (adapters `workforce`, `policy`, `vendor`, `risk_register`, `risk_acceptance`), `evidence`, `control-state`, `tasks`, `risks`, `score-history`.
- The gateway tools of section 11 without phase 2 tools. `AGENTS.md`, `GLOSSARY.md` and the ADR index updated.
- **Exit criteria:**
  - A new workspace adopts SOC 2 and sees a score on Overview within 2 s of the sync.
  - A member marks a control implemented and adds a proof. The score goes up in the same render, and `control.state_changed` reaches a test workflow.
  - A person without a background check gets one task. A recorded check closes it, and `HRS-05` gets a proof.
  - A risk acceptance with an expiry sets `accepted_until` on its controls. The clock expires it, and the task opens.
  - An API crash during a delivery loses nothing. The lease ends, and the delivery runs again with no duplicate proof or task.
  - `bun run check` passes, and the cold entry budget holds.

**Phase 2: cloud security and vendor reports**

- Port the cloud module (tables, scan import, classification) with the events of 8.2, `control-link`, and the `cloud_issue` adapter (9.1). `crm__set_cloud_issue_status`.
- `vendor-reports` and the `vendor_requirement` adapter (9.3).
- Score history on the framework sheet.
- **Exit:** a fixture scan with a critical issue links it through Jev, opens the owner task, and blocks the control after fix-by. A second scan that verifies the fix writes one fix proof and closes the task. `wont_fix` without an acceptance fails; with one, the block stops until expiry. A SOC 2 report upload sets `valid_until` and creates its customer requirements.

**Phase 3: pentests, policy drift, wave 2 frameworks, apps**

- Pentest port with resolve and reopen events (9.2). `policy-drift` and the `draft-policy-edit` skill (9.4). The `draft-policy` skill and a policy template set.
- The wave 2 frameworks (6.5). Slack and Jira catalog entries (section 10).
- **Exit:** a retest that resolves a finding writes fix proof on its linked control. When Okta is archived and Google Workspace is added as vendors, one drift task and one draft version open.

**Phase 4: devices and trust center**

- Device agent port (9.6) and `trust-claims` (9.7), with the public site as its own spec.
- **Exit:** a device that fails disk encryption opens one task for its person and fails `CRY-07.1`. A lost claim emits `trust_center.claim_lost`.

## 14. Testing

All tests use `bun:test` and explicit dependency injection, with no module mocks. Stores have memory versions (`hub-store-memory.ts`, and one per new service, as `workflow-store-memory.ts`). Time comes from an injected clock, as `createMemoryKv` tests do.

- **Pure (`packages/compliance`).** `controlCredit` for every row of 7.1. `requirementScore` and `frameworkScore` with the worked examples of 7.4 as fixtures (76%, 70%, 0.514, 0.965 met, 0.936). The 99 cap. Score unit rules for SOC 2 criteria and ISO leaves. Every adapter's `signals()` for every state in 9.1 to 9.6. `observedTools` and drift. Task rules (8.4.1) as a pure planner.
- **Catalog.** Fixture workbooks for each trap in 6.3. A test that counts match 6.5 on the real files (skipped when the sources are absent). Parent code rules per framework.
- **Catalog of events.** Every event has a subject, a label, an audience and a payload Schema with ids and codes only. `CrmEventType` equals the customer and retired events. Every listener's events exist. Listener ids are unique and kebab case.
- **Hub (memory store).** Dispatch inserts one delivery per listener and none for a type without listeners. Two dispatchers make no duplicates. Per-subject order with a failing middle event. Backoff, 8 attempts, failed, redrive. Lease expiry. Depth refusal at 5. Reconcile on a version change.
- **Hub (local Postgres and Redis from `turbo dev` infra, `*.integration.test.ts`).** The claim transaction with real `FOR UPDATE SKIP LOCKED` and advisory locks. A crash between prepare and apply. The workflow run and the delivery from one event.
- **Writers.** `columns.test.ts` (5.6). Proof, task, signal and risk upserts give one row when they run twice.
- **Web, pure.** Sidebar order and shortcuts (`pinned-order.test.ts`, `shortcuts.test.ts`, `sidebar-layout.test.ts`): tabs at ⌥0 to ⌥6, chats at ⌥7 to ⌥9, `page:` keys dropped. Record search sources for every new kind. `chat.test.ts` fixtures move off `page:companies`.
- **E2E (Playwright).** Cold entry and Overview with three cards and the collapsible. Input latency in the filter of a Tasks list with 5,000 rows. Adopt SOC 2, mark a control implemented, add a proof, and see the score change.

## 15. Open questions

1. **Entitlements.** comp-neo ties frameworks to paid offerings (`packages/contracts/src/billing/offerings.ts`). Which frameworks may a workspace adopt without a plan?
2. **People who are not members.** How do employees without a Comp AI account acknowledge policies and finish an awareness course? An employee portal (comp-neo has `apps/api/src/modules/portal`) or email links?
3. **Custom fields.** Do vendors and risks get custom fields (ADR 0024 field definitions), so Settings → Fields returns for the new kinds?
4. **CRM data.** When do the CRM tables go, and what export do existing workspaces get first?
5. **Jev link quality.** Candidates from all 1,591 SCF controls are a wider choice than comp-neo's domain-limited 8. Phase 2 measures precision against comp-neo's stored `CloudIssueControl` links before launch.
6. **Background checks and courses.** Built-in records only, or provider integrations (as catalog entries) in phase 3?
