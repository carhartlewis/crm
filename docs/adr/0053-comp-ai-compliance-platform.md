# 0053: Comp AI, a compliance platform

**Status:** proposed (2026-12). Supersedes in part [0018](0018-chats-spaces-and-folders.md) (the
pinned pages), [0023](0023-contacts-deals-and-activity.md),
[0024](0024-fields-money-views-intel-tracking.md), [0025](0025-records-fill-themselves.md),
[0027](0027-enrichment-through-treg.md), [0029](0029-contact-and-deal-research-is-memory.md),
[0038](0038-workflows.md) (the research and contact sync presets) and
[0040](0040-gmail-sync-behind-the-api.md) (mail sync runs). Amends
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

The sidebar shows CRM pages: Companies, Contacts, Deals and Workflows (`apps/web/src/lib/pages.ts`).
People can drag them into a new order, and the order is in the synced `sidebar` row.

comp-neo (at `d1ecc95`) is the reference Comp AI product. It imports SCF 2026.3 and STRM 2026.3
into release-scoped catalog tables (`packages/frameworks`), and it copies the controls of each
adopted framework into the workspace (`packages/db/src/framework-copy.ts`).

## Decision

- **The app name is Comp AI.** Every string that a person reads says "Comp AI": the web page
  title, the sidebar, sign-in, error pages, the desktop description and loopback page, the API's
  OAuth result page, Slack copy and the agent instructions. The agent calls the product "a
  compliance platform".
- **Internal identifiers keep `crm`.** The `@crm/*` packages, the `crm__` tool prefix, `crm1.`
  tokens, the `crm-agent` OAuth client, the Redis and BullMQ prefix `crm`, the eve agent
  `agents/crm`, the S3 bucket `crm`, the `crm:*` localStorage keys, the desktop partition
  `persist:crm-browser-*` and the `CRM_*` variables stay. A rename breaks stored workflow grants,
  live tokens, sessions, stored image URLs and saved preferences, and a person sees none of it.
- **Two renames are cheap and safe.** The OAuth `clientName` in `apps/api/src/services/Connections.ts`
  and the better-auth `appName` in `packages/core/src/auth/server.ts` are display text. The
  `appName` changes only after a check that no stored passkey or authenticator issuer uses it.
- **The sidebar has fixed tabs.** Overview (`/`), Tasks, People, Policies, Vendors, Risks and
  Workflows, in this order. People cannot drag, hide or unpin a tab. Under the tabs come Pinned
  chats, Folders and Recents, as now. The footer, Settings and `SettingsNav` stay.
- **Shortcuts follow the tabs.** ⌥0 opens Overview and ⌥1 to ⌥6 open the next six tabs. ⌥7 to ⌥9
  open the first three pinned chats. The `page:` keys in a stored `sidebar.pinned` are dropped on
  read, as `space:` keys are (0048).
- **The rail shows the seven tab icons** and the footer (amends 0035). The wide or closed choice,
  the resize edge and the narrow window rules of 0035 and 0036 do not change.
- **Overview is New chat with framework scores.** `/` keeps the chat composer. Above it, three
  cards show the first three frameworks of the workspace and their scores. A collapsible "Show N
  more" control shows the other frameworks in the same grid.
- **Five record kinds replace the CRM kinds.** Task, person, policy, vendor and risk each have a
  page with `DataTable` and `useListTable`, and a sheet in the `?sheet=` stack. Framework and
  control are record kinds with sheets but no tab. Create hotkeys are ⌥⇧T, ⌥⇧P, ⌥⇧O, ⌥⇧V and ⌥⇧R.
- **SCF 2026.3 with STRM 2026.3 is the one control catalog.** The catalog is global reference
  data in `scf_*` tables, keyed by release and natural key. The importer is a port of comp-neo's
  `packages/frameworks`. A workspace holds one `control` row per SCF control in scope, and every
  framework of the workspace shares that row.
- **A framework is an STRM focal document.** A framework has the FDI of its focal document, such
  as `general-aicpa-tsc-2017`. ISO 27001:2022 is two FDIs: the clauses and Annex A
  (`general-iso-27001-2022` and `general-iso-27002-2022`). Phase 1 ships SOC 2, ISO 27001:2022,
  the HIPAA Security Rule and GDPR.
- **Each framework has one score.** The score weights each requirement's controls by STRM
  strength times SCF weight. One pure function, `@crm/compliance/score`, computes it in the
  browser from synced rows and in the API for tools. The 0023 rule holds: the app does not store
  a live score. A daily snapshot row keeps the history.
- **The CRM record kinds leave the app.** Companies, contacts, deals, activity, the mail composer
  and Google Mail card, the currency and website visit settings, the Fields settings page,
  contact intel, people search and the CRM chat result cards go. Their routes redirect to `/`.
  Their `crm__` tools leave the gateway list.
- **The CRM data stays.** No table is dropped and no row is deleted. The API services stay, but
  the web app no longer calls them. A later ADR removes the tables after an export.
- **CRM presets are archived.** The `provision` job archives `research-company`, `research-contact`,
  `research-deal`, `fill-field`, `sync-calendar`, `sync-connected-mail` and `sync-google-mail` in
  every workspace and no longer adds them. The schedule tick no longer emits `mailbox.sync_due`.

## What this supersedes

- **0018:** the "Pinned" group of pages that people order and unpin. Pinned chats, Folders and
  Recents stay.
- **0023, 0024, 0029:** contacts, deals, deal contacts and activity in the app; the currency,
  saved views of CRM records, contact intel and the website visit settings. The rule "one rule
  set per kind in `@crm/core/records`" stays and covers the new kinds.
- **0025:** records that research themselves. Jev and `factOutcome` stay for vendor report facts.
- **0027:** people search and enrichment tools in chat. The `usage_event` ledger stays.
- **0038:** the research, fill and contact sync presets. Workflows, the engine and the editor stay.
- **0040:** mail sync runs on a schedule. The mailbox tables and code stay, without a schedule.

## Consequences

- Existing workspaces open on Overview with no framework. The empty card leads to Settings →
  Frameworks.
- People who built workflows on `company.created` or `deal.stage_changed` see them stop. Those
  events no longer occur, because nothing creates CRM records.
- Electric shapes for companies, contacts, deals and activity stop in the browser, so the first
  sync of a workspace is smaller.
- The catalog adds about 65,000 requirement rows and 75,000 requirement links per release. The
  catalog does not sync to the browser.
- The `crm` names stay in code and infrastructure. New code still says "workspace", and new UI
  copy says "Comp AI".
- `AGENTS.md` changes in phase 1: the "Workspace shell", "Chats" and records bullets describe the
  new tabs and kinds.
