# 0053: Comp AI, a compliance platform

**Status:** proposed (2026-12). Supersedes in part
[0013](0013-connections-through-an-mcp-gateway.md) (the catalog entry and who owns a connection),
[0017](0017-memory-fact-copy-for-search.md) (record facts in ⌘K),
[0018](0018-chats-spaces-and-folders.md) (the pinned pages),
[0023](0023-contacts-deals-and-activity.md), [0024](0024-fields-money-views-intel-tracking.md),
[0025](0025-records-fill-themselves.md), [0026](0026-research-is-the-graph-core.md) (record
research cores), [0027](0027-enrichment-through-treg.md),
[0029](0029-contact-and-deal-research-is-memory.md), [0032](0032-one-contact-per-person.md),
[0038](0038-workflows.md) (the research and contact sync presets, the meaning of an app grant,
and who publishes a write grant), [0040](0040-gmail-sync-behind-the-api.md) (mail sync runs) and
[0041](0041-one-mailbox-per-google-sign-in.md) (the Google Mail card in Connections). Amends
[0035](0035-sidebar-closes-to-an-icon-rail.md) (what the rail shows). The hub is
[0054](0054-compliance-hub.md). Spec: `.scratch/compliance-hub/spec.md`.

## Context

The product changes from a CRM to a compliance platform with the name Comp AI. The stack stays as
it is: Bun, Effect, Prisma 8, Electric, TanStack DB, eve and BullMQ.

The brand is already part Comp AI. `apps/web/src/components/brand.tsx` draws the Comp AI mark, the
desktop build sets `NAME = "Comp AI"` (`apps/desktop/package.ts`), and the main process calls
`app.setName("Comp AI")` (`apps/desktop/src/main.ts`). The web app still says "CRM": the page
title in `apps/web/index.html`, "Ask CRM" in `components/shell/app-sidebar.tsx`, and the sign-in
title in `routes/_guest/sign-in.tsx`.

The product is not in production. No customer data exists. The stored values that hold internal
`crm` names are dev data.

The sidebar shows CRM pages: Companies, Contacts, Deals and Workflows (`apps/web/src/lib/pages.ts`).
People can drag them into a new order, and the order is in the synced `sidebar` row.

The integrations package (`packages/integrations`) holds MCP apps only. Each connection belongs to
one member in one workspace (0013). Slack and Google Mail use separate hand-written flows.

comp-neo (at `d1ecc95`) is the reference Comp AI product. It imports SCF 2026.3 and STRM 2026.3
into release-scoped catalog tables (`packages/frameworks`), and it copies the controls of each
adopted framework into the workspace (`packages/db/src/framework-copy.ts`). It has three
connection stores: chat MCP connections, vendor API connections and cloud environments. Its cloud
security is a separate module with its own pages (`packages/cloud-scans`, `packages/vendor-scans`).

## Decision

- **The app name is Comp AI.** Every string that a person reads says "Comp AI": the web page
  title, the sidebar, sign-in, error pages, the desktop description and loopback page, the API's
  OAuth result page, Slack copy and the agent instructions. The agent calls the product "a
  compliance platform".
- **Internal names change from `crm` to `comp`.** The product is pre-production, so no customer
  value depends on the old names. One name in the code and the product prevents confusion. Each
  later release makes a rename more expensive. Packages become `@comp/*`, gateway tools `comp__`,
  agent tokens `comp1.` and the OAuth client `comp-agent`. The Redis and BullMQ prefix, the eve
  agent `agents/comp`, the bucket, the storage keys, the desktop partition and the `COMP_*`
  variables also change.
- **Five things keep `crm`.** The applied migration folders keep their names, because Prisma
  records them. The Supermemory namespace prefix stays, because Supermemory cannot rename a
  namespace. The Docker volume names stay, because Docker cannot rename a volume. The GitHub repo
  `carhartlewis/crm` and other products' names, such as "Attio CRM", also stay. Spec 4.1 has the
  full map and the steps.
- **Display names change.** The OAuth `clientName` in `apps/api/src/services/Connections.ts` and
  the agent client name in `packages/core/src/auth/mcp.ts` change. The better-auth `appName` in
  `packages/core/src/auth/server.ts` changes only after a check that no stored passkey or
  authenticator issuer uses it.
- **The sidebar has fixed tabs.** Overview (`/`), Tasks, People, Policies, Vendors, Risks and
  Workflows, in this order. People cannot drag, hide or unpin a tab. Under the tabs come Pinned
  chats, Folders and Recents, as now. The footer, Settings and `SettingsNav` stay.
- **Shortcuts follow the tabs.** ⌥0 opens Overview, and ⌥1 to ⌥6 open the next six tabs. ⌥7 to
  ⌥9 open the first three pinned chats. The web app drops `page:` keys when it reads
  `sidebar.pinned`. The server decodes them for one more release. Then it drops them, as it drops
  `space:` keys (0048).
- **The rail shows the seven tab icons** and the footer (amends 0035). The wide or closed choice,
  the resize edge and the narrow window rules of 0035 and 0036 do not change.
- **Overview is New chat with framework scores.** `/` keeps the chat composer. Above it, three
  cards show the first three frameworks of the workspace and their scores. A collapsible "Show N
  more" control shows the other frameworks in the same grid.
- **Five record kinds replace the CRM kinds.** Task, person, policy, vendor and risk each have a
  page with `DataTable` and `useListTable`, and a sheet in the `?sheet=` stack. Framework and
  control are record kinds with sheets but no tab. Create hotkeys are ⌥⇧T, ⌥⇧P, ⌥⇧O, ⌥⇧V and ⌥⇧R.
- **Every vendor is one kind of record.** AWS, Google Workspace, GitHub, Okta and T3 Code are all
  vendors in the Vendors tab. A vendor has no type or category field. The app has no cloud
  security module, page or record kind.
- **An integration lets a vendor connect.** `@comp/integrations` holds the catalog. An entry has a
  connect method, capabilities and an audience. `vendor.integration` names the entry of a vendor.
  A vendor with an entry shows Connect on its sheet. A vendor without an entry, such as T3 Code,
  has no Connect. It is still a full vendor with reports, risks and requirements.
- **A connection is the same for every integration.** The catalog entry sets what a connection
  gives. `tools` gives tools to the agent and to workflows, such as Google Workspace in a
  workflow. `scan` gives a Prowler scan, for cloud entries such as AWS. A later capability adds one
  variant. Scan is a capability of a connection, not a separate module.
- **A connection belongs to the workspace and to one vendor.** Table `connection` gets
  `vendor_id`. Owners and admins make a connection of a `workspace` entry, and every member uses
  it. A `personal` entry, such as Granola, has one connection per member, and only that member
  sees its tools. Workflow steps use workspace connections only.
- **A scan runs on an interval and on demand.** `connection.scan_interval_minutes` holds the
  interval: default 1440, from 60 to 43,200. Each scan is a direct BullMQ job in the API. Prowler
  runs in a one-shot sandbox that reaches only the provider's API hosts. AWS ships first.
- **Scan findings are signals of their vendor.** A finding is a `vendor_finding` row. The hub
  links it to a control through Jev, opens a task for the control owner, and writes fix proof when
  a full scan confirms the fix. A high or critical `wont_fix` needs a risk acceptance with an
  expiry (0054).
- **Credentials stay in the API.** The API seals them with AES-256-GCM and never syncs them. Only
  the API opens them. A scan gets short-lived credentials only.
- **SCF 2026.3 with STRM 2026.3 is the one control catalog.** The catalog is global reference
  data in `scf_*` tables, keyed by release and natural key. The importer is a port of comp-neo's
  `packages/frameworks`. A workspace holds one `control` row per SCF control in scope, and every
  framework of the workspace shares that row.
- **A framework is an STRM focal document.** A framework has the FDI of its focal document, such
  as `general-aicpa-tsc-2017`. ISO 27001:2022 is two FDIs: the clauses and Annex A
  (`general-iso-27001-2022` and `general-iso-27002-2022`). Phase 1 ships SOC 2, ISO 27001:2022,
  the HIPAA Security Rule and GDPR.
- **SOC 2 shows the full AICPA criteria text.** The SOC 2 STRM file has no criteria text and no
  criterion names. The importer reads both from an AICPA source file in
  `packages/compliance/sources/aicpa/` and joins them on the FDE #. The app shows the text of every
  criterion and point of focus. The app shows no notice or attribution next to catalog text.
- **Each framework has one score.** The score weights each requirement's controls by STRM
  strength times SCF weight. One pure function, `@comp/compliance/score`, computes it in the
  browser from synced rows and in the API for tools. The 0023 rule holds: the app does not store
  a live score. A daily snapshot row keeps the history.
- **The CRM record kinds leave the app.** Companies, contacts, deals, activity, the mail composer
  and Google Mail card, the currency and website visit settings, the Fields settings page,
  contact intel, people search and the CRM chat result cards go. Their routes redirect to `/`.
  Their tools leave the gateway list.
- **The CRM data stays.** No table is dropped and no row is deleted. The API services stay, but
  the web app no longer calls them. A later ADR removes the tables after an export.
- **The CRM presets retire.** `SYSTEM_PRESETS` becomes empty, as in comp-neo. The `provision` job
  archives `research-company`, `research-contact`, `research-deal`, `fill-field`,
  `sync-calendar`, `sync-connected-mail` and `sync-google-mail` in every workspace. The schedule
  tick no longer emits `mailbox.sync_due`. Every core check is a direct job (0054).

## What this supersedes

- **0013:**
  - "An app is one catalog entry … Nothing else is per app." An entry also has `connect`,
    `capabilities` and `audience`. An `mcp-oauth` entry still has no scopes and no tool list.
  - "OAuth is discovered, not configured." This holds for `mcp-oauth` only. An `oauth` entry
    names its scopes, and the API config holds its client.
  - "Connections belong to a user in a workspace." A connection belongs to a workspace and a
    vendor. Only a connection of a `personal` entry belongs to one member.
  - "`<app>__<tool>`." The tool prefix is the connection key, so two Google Workspace
    accounts do not collide.
  - Custom connectors: only owners and admins add or remove one.
  - These rules stay: tokens sealed in the API, the one `/api/mcp` gateway, `comp-agent` as its
    only client, and the `read` or `write` tool filter.
- **0017:** company, contact and deal facts in ⌘K, and the record Knowledge tab. Workspace facts
  stay in ⌘K, and the synced copy stays.
- **0018:** the "Pinned" group of pages that people order and unpin. Pinned chats, Folders and
  Recents stay.
- **0023, 0024, 0029:** contacts, deals, deal contacts and activity in the app; the currency,
  saved views of CRM records, contact intel and the website visit settings. The rule "one rule
  set per kind in `@comp/core/records`" stays and covers the new kinds.
- **0025:** records that research themselves. Jev and `factOutcome` stay for vendor report facts.
- **0026:** the company research core, and the contact and deal cores that 0029 adds. The
  workspace graph keeps its research core.
- **0027:** people search and enrichment tools in chat. The `usage_event` ledger stays.
- **0032:** one contact per person and the New contact sheet. A person row is unique per email
  in a workspace.
- **0038:** the research, fill and contact sync presets. An app grant's `connectionId` holds the
  `cnx_` id of a workspace connection. The member that a run acts as no longer decides which
  credentials a step uses. A step with a write app grant needs an owner or admin to publish.
  Workflows, the engine and the editor stay.
- **0040:** mail sync runs on a schedule. The mailbox tables and code stay, without a schedule.
- **0041:** the Google Mail card leaves the Connections list. The mailbox rules stay. A Google
  Workspace vendor connection is a separate admin connection.

## Consequences

- Existing workspaces open on Overview with no framework. The empty card leads to Settings →
  Frameworks.
- People who built workflows on `company.created` or `deal.stage_changed` see them stop. Those
  events no longer occur, because nothing creates CRM records.
- Electric shapes for companies, contacts, deals and activity stop in the browser, so the first
  sync of a workspace is smaller.
- The catalog adds about 65,000 requirement rows and 75,000 requirement links per release. The
  catalog does not sync to the browser.
- The rename is the first step of phase 1. Dev Postgres gets one migration, and Redis and the
  local bucket get one-off scripts. Nobody resets or drops a database (spec 4.1).
- Old dev chats lose their eve sessions, and their old tool cards do not draw. Saved browser
  preferences reset. This is dev data only.
- Adding an app is one catalog entry with a connect method. The app no longer needs a remote MCP
  server.
- Personal settings → Connections lists the member's personal connections. Workspace connections
  live on vendor sheets.
- Every environment that scans needs a sandbox token and the API's own AWS principal.
- `AGENTS.md` changes in phase 1: the internal names, the "Connections" bullets, and the
  "Workspace shell", "Chats" and records bullets describe the new names, tabs and kinds.
