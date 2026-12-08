# Comp AI and the compliance hub

Status: proposed (2026-12-03). Not built.
Owner: Lewis
Reference: comp-neo at `d1ecc95`: `packages/frameworks` (catalog import), `packages/db/src/framework-copy.ts` (adoption), `packages/events` and `apps/trigger/src/events` (event bus), `packages/framework-provisioning` (evidence jobs), `apps/trigger/src/cloud-scans/classification.ts` (Jev control links), `packages/vendor-scans` and `packages/cloud-scans` (Prowler scans), `packages/security/src/cloud-scan` (fingerprints and runner scripts), `packages/vendor/src/aws-template.ts` (AWS role setup). SCF 2026.3 workbook and the 268 STRM 2026.3 workbooks.
ADR: [0053 "Comp AI, a compliance platform"](../../docs/adr/0053-comp-ai-compliance-platform.md) and [0054 "The compliance hub"](../../docs/adr/0054-compliance-hub.md). 0053 supersedes parts of 0013, 0017, 0018, 0023, 0024, 0025, 0026, 0027, 0029, 0032, 0038, 0040 and 0041. 0054 supersedes parts of 0038.

## 1. Summary

The CRM becomes **Comp AI**, a compliance platform. The stack, the chat, the workflows and the desktop app stay. Internal names change from `crm` to `comp` (4.1). Four things change:

- **The shell.** The sidebar has seven fixed tabs: Overview, Tasks, People, Policies, Vendors, Risks and Workflows. Overview is the chat page at `/`, with three framework score cards above the composer. The CRM pages leave the app; their data stays.
- **The catalog.** SCF 2026.3 with STRM 2026.3 is the one control catalog. A framework is an STRM focal document. A workspace copies the controls and requirements of the frameworks it adopts. Each SCF control is one row per workspace, shared by every framework.
- **Vendors connect.** Every vendor is one kind of record. A vendor whose catalog entry has an integration shows Connect. A connection gives tools to the agent and workflows, and a cloud connection also gets a Prowler scan. Scan findings are signals of their vendor.
- **The hub.** Every module connects to one event bus through one adapter. A module writes events to the outbox in its own transaction. Every core check is a system workflow whose locked built-in step runs as a direct BullMQ job in the API (ADR 0057). The checks turn module facts into **control signals**, and generic writers turn signals into evidence proofs, owner tasks, control state, risks and trust claims. Because signals name SCF controls, one change updates every framework at once.

Workflows hold the core checks as system workflows and the custom automations that members write with the workflow agent, such as a Slack post or a Jira issue. Workflow triggers read the same event catalog, and steps can use the tools of vendor connections.

## 2. Goals and non-goals

**Goals**

1. Every string that a person reads says "Comp AI". Internal names change from `crm` to `comp` (0053, 4.1).
2. The sidebar shows Overview, Tasks, People, Policies, Vendors, Risks and Workflows, plus Pinned chats, Folders and Recents.
3. Overview shows the workspace's frameworks and their scores above the chat.
4. Tasks, People, Policies, Vendors and Risks are full record kinds: a synced list, a sheet, a create sheet, a hotkey and ⌘K.
5. The SCF and STRM catalog imports with no loss. In phase 1, a workspace can adopt SOC 2, ISO 27001:2022, the HIPAA Security Rule and GDPR.
6. One hub updates controls, evidence, tasks, risks and the trust center for every module and framework. A new module or scanner adds one adapter, and a new framework adds one entry (8.10).
7. A vendor whose catalog entry has an integration connects from its sheet. One connection model gives tools and, for cloud vendors, a scheduled Prowler scan (9.1).
8. Vendor scan findings use Jev's control link, open control owner tasks, write fix proof, and link a `wont_fix` finding to a risk acceptance with an expiry.

**Non-goals (this spec)**

- Plans and framework entitlements. Any owner or admin can adopt any supported framework (section 15).
- A public trust center site. The hub keeps trust claims ready; the site is a later module.
- Removal of the CRM tables. A later ADR does it after an export.
- An employee portal for people who are not members (section 15).
- A port of every comp-neo module. This spec defines what the hub needs from each one.

## 3. Terms (add to `GLOSSARY.md`)

| Term | Meaning |
|---|---|
| Comp AI | The product name in the app. Code, packages and infrastructure use `comp` (ADR 0053, 4.1). |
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
| Source | A module row that produces signals: a vendor finding, a pentest run or finding, a vendor, a customer requirement, a policy, the risk register, a risk acceptance, a check kind of the workforce or a device check kind. |
| Source link | A link from a source to an SCF control, from Jev, a rule or a member (table `source_control_link`). |
| Integration | A catalog entry in `@comp/integrations`: a connect method, capabilities and an audience. A vendor with an integration shows Connect (9.1). |
| Connection | One connected account of a vendor (table `connection`). It is the same for every integration. Its capabilities come from the catalog entry. |
| Capability | What a connection gives: `tools` (for the agent and workflows) or `scan` (a Prowler scan). More can come later. |
| Scan | One Prowler run on a connection with the `scan` capability, on its interval or on demand (table `vendor_scan`). |
| Vendor finding | One failed check from a scan, on one resource of a vendor (table `vendor_finding`). Its signals are signals of that vendor. |
| Signal adapter | The one module part the hub calls: it reads a source and returns its signals. It also holds the module's task rules, clock columns and link text (`@comp/compliance/adapters`, 8.10). |
| Counting proof | A proof that is not revoked and whose `valid_until` is empty or later than now (7.0). |
| Counting check | A person check with status `passed` or `exempt` whose `valid_until` is empty or later than now (7.0). |
| Hub | The event bus and its listeners (`Hub` service, `hub` queue). |
| Listener | Code that the hub runs for given events, as a direct BullMQ job (ADR 0054). Each listener is the built-in step of one system workflow, `check:<id>` (ADR 0057). |
| Delivery | One event for one listener (table `hub_delivery`): pending, running, done, failed or paused. Each delivery is one run of its check's system workflow. |
| System check | A system workflow (`check:<id>`) whose first step is a locked built-in step that the API runs: a hub listener or vendor scans (section 10). |
| Built-in step | A step of kind `builtin` (`{ action: "hub:<listener>" }` or `scans:scan`) that the hub or the scans queue runs, never eve. Nobody can edit, move or delete it. |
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

### 4.1 The name and the internal names

**User-visible strings.** Change these strings. Web: `apps/web/index.html` (`<title>Comp AI</title>`), `components/shell/app-sidebar.tsx`, `routes/_guest/sign-in.tsx`, `components/route-states.tsx`, `components/workflows/panel-boundary.tsx`, `components/memory/memory-view.tsx`, the settings pages, `components/connections/slack-card.tsx`, `lib/record-agent.ts` and `packages/ui/src/patterns/workflow/copy.ts`. Desktop and API: `apps/desktop/package.ts` (description), `apps/desktop/src/loopback.ts`, `apps/api/src/http/routes.ts` (the OAuth result page), `apps/api/src/http/slack.ts`, `apps/api/src/services/desktop-handoff.ts`, `apps/api/src/services/Connections.ts` (`clientName`), `packages/core/src/auth/mcp.ts` (client name), and the runner strings in `packages/workflows/src/runner`.

- Run `bun run generate:runner-source` in `packages/workflows` after the runner strings change.
- The agent prompts change from "CRM" to "Comp AI, a compliance platform": `apps/agent/agents/crm/agent/instructions.md`, `instructions/record.ts`, `lib/agent-context.ts`, `channels/slack.ts` (`botName: "Comp AI"`), `lib/gateway-auth.ts`, `lib/crm-memory.ts`, `hooks/chat-title.ts`, `hooks/workflow-settle.ts`, the memory prompts in `apps/api/src/services/Memory.ts`, `fact-judge.ts`, `fact-subject.ts`, and `packages/memory/src/recall.ts` and `jev.ts`.
- `packages/core/src/auth/server.ts` `appName` changes to "Comp AI" only after a check that no passkey or authenticator issuer reads it.
- `packages/integrations/src/catalog.ts` keeps "Attio CRM", "Close CRM" and "Streak CRM": those are other products.

**Internal names.** Every internal `crm` name changes to `comp` (ADR 0053). The rename is the first step of phase 1 (section 13). The other sections of this spec use the new names. File paths in this spec are today's paths; the rename moves the files and folders that the map names.

| # | Current | New | Where defined |
|---|---|---|---|
| 1 | Package scope `@crm/*` (11 packages, with `@crm/typescript-config`) | `@comp/*` | `name` in the `package.json` of `apps/{agent,api,desktop,web}` and `packages/{core,integrations,mail,memory,typescript-config,ui,workflows}`; every import; `bun.lock` |
| 2 | Root package `crm` | `comp` | `package.json` |
| 3 | Turbo task references `@crm/core#db:migrate`, `@crm/api#dev`, `@crm/web#dev`, `@crm/web#routes:watch`, `@crm/agent#dev`; CI filter `--filter @crm/desktop` | `@comp/…` | `apps/{api,web,desktop,agent}/turbo.json`; `.github/actions/package-desktop/action.yml`, `.github/workflows/release-desktop.yml` |
| 4 | Gateway tool prefix `crm__` | `comp__` | Built in `apps/api/src/services/crm-tools.ts`. Parsed in `WorkflowEngine.ts`, `workflow-tools.ts`, `workflow-step-tool.ts`, `apps/web/src/lib/tool-results.ts` and `turn-records.ts`. Named in prompts and skills |
| 5 | Agent token prefix `crm1.` | `comp1.` | `packages/core/src/auth/agent-token.ts` (`AGENT_TOKEN_PREFIX` and its parser) |
| 6 | MCP client id `crm-agent` | `comp-agent` | `packages/core/src/auth/mcp.ts`; `apps/agent/agents/crm/agent/lib/gateway-auth.ts` |
| 7 | Workflow grant kind `{ kind: "crm" }` | `{ kind: "comp" }` | `packages/workflows/src/definition.ts`, `agent-token.ts`, `workflows/agent/lib/workflow-api.ts`, `editor-tools.ts`, the runner's `grantsOf` |
| 8 | Step SDK `{ inputs, crm }`, `crm.tools`, `crm.apps`, `crm.wait`, `crm.emit`, `crm.skip`, `crm.retry`, `crm.log`, `CrmError` | `{ inputs, comp }`, `comp.*`, `CompError` | `packages/workflows/src/runner/runner.ts`, `sdk.ts`, `runner/constants.ts`; the preset step code; `workflows/agent/instructions.md` |
| 9 | Eve agent folder and mount `apps/agent/agents/crm`, `/eve/crm/v1`, `dev:crm`, `eve dev --agent crm` | `agents/comp`, `/eve/comp/v1`, `dev:comp` | The folder (eve takes the agent name and route from it); `apps/agent/package.json`; `apps/api/src/config.ts`; `agent-route.ts`; `apps/agent/tsconfig.json`; relative imports in `apps/agent/shared/browser` |
| 10 | Eve memory slot `memory/crm.ts`, `RECALL_ID "crm-memory"`, `<crm_memory>` | `memory/comp.ts`, `comp-memory`, `<comp_memory>` | `agents/crm/agent/memory/crm.ts` (eve takes the slot and tool prefix from the file name); `lib/memory-provider.ts`; `packages/memory/src/recall.ts`; `call-approval` and its tests |
| 11 | Redis KV prefix `crm` | `comp` | `apps/api/src/services/Kv.ts`; `apps/agent/agents/crm/agent/lib/gateway.ts` |
| 12 | BullMQ prefix `crm:bull` | `comp:bull` | `apps/api/src/services/workflow-bullmq.ts`, `memory-copy-bullmq.ts` |
| 13 | Raw Redis keys `crm:workflow:slots:*`, `crm:mail:sent:*`, `crm:browser:*` | `comp:…` | `workflow-slots.ts`, `mail-send.ts`, `apps/agent/shared/browser/{broker,bus,relay}.ts`, `apps/agent/scripts/browser-perf.ts` |
| 14 | Local bucket and credentials `crm`, `crm-local`, `crm-local-secret` | `comp`, `comp-local`, `comp-local-secret` | `apps/api/src/config.ts`; `compose.yaml`; `apps/api/.env.example` |
| 15 | Compose project, database and Electric secret: `name: crm`, `POSTGRES_DB: crm`, `DATABASE_URL …/crm`, `crm-local-…`, container `crm-redis-1`; test databases `crm_workflows_engine_test` and `crm_index_test`; probe container `crm-browser-probe` | `comp`, `comp-local-…`, `comp-redis-1`, `comp_workflows_engine_test`, `comp_index_test`, `comp-browser-probe` | `compose.yaml`; `apps/api/.env.example`; `packages/core/.env.example`; `apps/agent/scripts/browser-perf.ts`; `apps/api/src/services/workflow-engine.integration.test.ts`, `memory-mirror.integration.test.ts` |
| 16 | Browser storage keys `crm:pinned:*`, `crm:sidebar-sections:*`, `crm:permission-mode:*`, `crm:chat-snapshot:*`, `crm:table-columns:*`, `crm:memory-layout:v1:*`, `crm:browser-display`, `crm:browser-cookie-import`, `crm:workspace-change`, `crm.artifact.chat-width`; the cookie `crm_desktop_handoff` | `comp:…`, `comp.artifact.chat-width`, `comp_desktop_handoff` | `apps/web/src/lib/{pinned-order,sidebar-sections,permission-mode,chat-snapshot,memory-layout,browser,session}.ts`; `packages/ui/src/patterns/data-table/stored-columns.ts`; `apps/web/src/components/chat/artifact-divider.tsx`; `packages/core/src/auth/desktop-handoff.ts` (`HANDOFF_COOKIE`) |
| 17 | 18 env vars `CRM_*` (`CRM_WEB_URL`, `CRM_API_URL`, `CRM_PACKAGED_*`, `CRM_DESKTOP_*`, `CRM_BROWSER_*`, `CRM_STEP_STDIO`, `CRM_HARNESS_RELAY`, `CRM_EVAL_BROWSER`, `CRM_NATIVE_BROWSER_TRACE`) | `COMP_*` | `apps/desktop/build.ts`, `main.ts`, `dev.ts` (`startsWith("CRM_")`); `apps/agent/agents/crm/agent/lib/gateway.ts`, `editor-api.ts`; `apps/agent/turbo.json`; `.github/**`; GitHub repo variables and deployed envs |
| 18 | 14 HTTP headers `x-crm-*` | `x-comp-*` | `apps/agent/shared/crm-auth.ts`; `apps/api/src/http/client-ip.ts`; `packages/core/src/auth/server.ts`; `packages/workflows/src/runner/constants.ts`; `chat-agent.ts`; `workflow-editor-agent.ts`; `workflows/agent/lib/caller.ts` |
| 19 | Eve auth names: authenticator `crm-proxy`, principal `crm-api` (constant `CRM_API_PRINCIPAL`), connection instance key `crm-sign-in` | `comp-proxy`, `comp-api` (`COMP_API_PRINCIPAL`), `comp-sign-in` | `apps/agent/shared/crm-auth.ts`; `workflows/agent/lib/steps-route.ts`; `agents/crm/agent/connections/connections.ts` |
| 20 | Desktop bridge `window.crmDesktop` | `window.compDesktop` | `packages/core/src/desktop/index.ts`; `apps/web/scripts/native-host-check-page.tsx` |
| 21 | Native browser partition `persist:crm-browser-<hex>` and CDP `browserContextId "crm"` | `persist:comp-browser-<hex>`, `"comp"` | `packages/core/src/desktop/index.ts`; `apps/desktop/src/security.ts`; `apps/desktop/src/native-browser/cdp.ts`; scripts |
| 22 | Desktop dev data folder `appData/@crm/desktop` | `appData/@comp/desktop` | `apps/desktop/src/main.ts` |
| 23 | Sandbox paths and names `/opt/crm/runner.ts`, `/usr/local/share/crm-browser-runtime`, `crm-browser-sandbox`, `.crm-browser/owner.json`, `/workspace/.crm-browser/profile`, session default `"crm"` | `comp` in each | `workflows/agent/lib/run-step.ts`; `workflows/agent/sandbox.ts`; `agents/crm/agent/sandbox/Dockerfile`; `sandbox/workspace/browser/package.json`; `apps/agent/shared/browser/worker.ts`, `runtime.ts` |
| 24 | code.storage repo `crm-workflow-<id>`, JWT subject `crm-eve` and git author `eve@crm.invalid` | `comp-workflow-<id>`, `comp-eve`, `eve@comp.invalid` | `apps/api/src/services/workflow-admin-store-pg.ts`; `packages/core/src/code-storage.ts` |
| 25 | Gateway MCP client `crm-connections` and `clientId: "crm"` | `comp-connections`, `"comp"` | `packages/integrations/src/gateway.ts` |
| 26 | HttpApi `CrmApi` and `HttpApi.make("crm")` | `CompApi`, `"comp"` | `packages/core/src/api/index.ts` |
| 27 | Types `Crm*` (`CrmTools`, `CrmError`, `CrmCaller`, `CrmDirectory`, `CrmMemory`, `CrmEventType` and the others) and names `crm*` (`crmCaller`, `crmTools`, `crmProxy`, `crmToken` and the others) | `Comp*`, `comp*` | Across the packages |
| 28 | Files and folders `crm-tools.ts`, `crm-directory.ts`, `crm-auth.ts`, `crm-token.ts`, `crm-caller.ts`, `crm-memory.ts`, `use-crm.ts`, the skill folder `skills/crm-tools/` | `comp-…` | Across the packages (eve takes the skill name from the folder) |
| 29 | Oxlint plugin `crm`, rule `crm/no-direct-effect`, `tools/oxlint/crm-plugin.mts` | `comp`, `comp/no-direct-effect`, `comp-plugin.mts` | `.oxlintrc.json`; every disable comment; `AGENTS.md` |
| 30 | CSS keyframes `crm-enter`, `crm-fade`, `crm-pop`, `crm-shimmer`, `crm-cursor-*` | `comp-…` | `packages/ui/src/styles/globals.css` |
| 31 | Temp folder and test prefixes `crm-runner-`, `crm-lint-`, `crm-env-`, `crm-cert-`, `crm-test-`, `crm-cookies-`, `crm-desktop-`, `crm-dmg-`, `crm-site-`, `crm-sdk-check-`; the test MIME content id `logo@crm` | `comp-…`, `logo@comp` | Tests, `apps/desktop` and `apps/agent/shared/save-website-source.ts` |
| 32 | Names in `AGENTS.md` and `GLOSSARY.md` | the new names | Old ADRs keep their history as written |

**Names that stay**

| Name | Why it stays |
|---|---|
| Migration folders `20261127T0356_crm_records` and `20261127T0429_crm_fields_rates_views` | They are applied. The Prisma 8 history records their names and hashes. |
| Supermemory namespace prefix `crm<hash>` (`memoryPrefix`, `packages/memory/src/namespace.ts`) | Every memory and every `memory_source` and `memory_fact` row keys on it. Supermemory cannot rename a namespace. |
| Docker volumes `crm_postgres`, `crm_electric`, `crm_storage` | Docker cannot rename a volume. `compose.yaml` sets each volume `name:` to its current name, so the project rename keeps the data. |
| Update feed repo `carhartlewis/crm` (`apps/desktop/package.ts`) | It is the GitHub repo, not an internal name. |
| Tracking script globals `window.crm`, `window.crm.identify`, `window.crm.company` and the visitor key `crm_vid` (`apps/api/src/http/tracking-script.ts`, `packages/core/src/tracking`) | Customer sites call these names, and visitor browsers keep the key. A rename breaks those sites and loses every visitor id. |
| "Attio CRM", "Close CRM" and "Streak CRM" | Other products. |
| Release `appId` `ai.trycomp.desktop` | It is already correct. |
| Cookies `sidebar_state`, `sidebar_width`, `workflow_*` | They hold no `crm`. |

The `com_` record id prefix and the name comp-neo are not `crm` names. Keep them out of every search and replace.

**Steps.** One pull request renames the code. One deploy ships the API, the agent, the web app and the runner together. They share the token prefix, the headers, the grant kind, the tool prefix and the eve auth names. Never reset or drop a database.

1. **Code.** Rename every row of the map. Run `bun install` to write `bun.lock`, then `bun run generate:runner-source` in `packages/workflows`, then `bun run check`. The retired presets need no new `version`, because `SYSTEM_PRESETS` was empty in phase 1 (10); ADR 0057 later fills it with the system checks, which are new presets.
2. **Postgres values.** Add one data migration, `<timestamp>_rename_comp`, under `packages/core/migrations/app/`. It changes values only:
   - In the stored definitions (`workflow_version`, `workflow.draft_definition`, `workflow.draft_graph` and `workflow_draft_checkpoint`), it changes the grant kind `crm` to `comp`.
   - In stored step code, it changes `{ inputs, crm }` to `{ inputs, comp }`, `crm.<sdk call>` to `comp.<sdk call>` and `CrmError` to `CompError`. It changes only the names of row 8. A test runs it on fixture rows and parses each result.
   - It removes the `crm-agent` row of `oauthClient` and its tokens (`oauthAccessToken`, `oauthRefreshToken`, `oauthConsent`). The API registers `comp-agent` at startup, and the agent signs in again without a prompt.
   - In every image column that `ImageCache` writes, such as `user.image` and `workspace.logo`, it changes the local bucket path `/crm/` to `/comp/`. Vercel Blob URLs do not change.
3. **Database name.** A new script, `bun run infra:rename`, runs `ALTER DATABASE crm RENAME TO comp` in the local container. Stop Electric, the API and the agent first. Then change `DATABASE_URL`, the storage values and the Electric secret in each `.env` to match `.env.example`.
4. **Redis.** A new script, `bun run rename:redis` (`apps/api/scripts`), runs while the API and the agent are stopped. It walks the `crm:*` keys with `SCAN` and renames each key to `comp:*`, including `crm:bull:*`. `RENAME` keeps the TTL of each key. So sessions, rate limits, the shared enrichment cache (ADR 0028), chat history and delayed jobs stay. A second run changes nothing. The script refuses a host that is not local unless `ALLOW_REMOTE_MIGRATE=1`.
5. **Local bucket.** A new script, `bun run rename:storage`, copies every object of the RustFS bucket `crm` to `comp` through Bun's `S3Client`. It leaves `crm` in place. The compose healthcheck creates `comp` and its `public/` policy. Production uses Vercel Blob and needs no copy.
6. **Browser values.** The web app reads only the new keys. Old `crm:*` localStorage values stay unused, so saved preferences reset once. The web app reads only `compDesktop`. An installed nightly has no bridge until it updates, and the web app already works without one. Its native browser refuses the new partition until it updates. Dev sign-ins in `appData/@crm/desktop` are lost.
7. **External values.** Before the deploy, create the GitHub repo variables `COMP_WEB_URL` and `COMP_API_URL`, the deployed `COMP_*` variables, and `AGENT_URL` with `/eve/comp/v1`. Change the Vercel eve routes. Rebuild the workflows sandbox snapshot. Old code.storage repos stay unused.
8. **Old dev chats.** Their eve sessions belong to the agent `crm`, so a new message starts a new session. Stored tool names `connections__crm__*` do not draw as cards. Nothing converts them.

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
- **Order.** `pinned-order.ts` keeps only `chat:<id>` keys. `normalizeOrder` drops `page:` keys, as it drops unknown keys now. The server's `parsePinKey` (`@comp/core/chat`) keeps `page` as a kind for one release, so old rows still decode.
- **Shortcuts.** `lib/shortcuts.ts`: `newChat` (⌥0) becomes `overview`. Overview keeps its own ⌥0 binding. `pinnedShortcut(i)` serves the six tabs after Overview at `i < 6` (⌥1–⌥6) and the first three pinned chats at `6 ≤ i < 9` (⌥7–⌥9). `components/shell/shortcuts.tsx` binds them.
- **Groups.** `ChatNav` renders `PinGroup "Pinned chats"`, `FoldersGroup` and `RecentsGroup`. The `PinGroup "Pinned"` of pages goes. `lib/sidebar-sections.ts`: `SidebarSection` becomes `"pinned-chats" | "folders" | "recents"`. Tabs do not collapse.
- **Header.** The "Ask CRM" New chat button goes: Overview is the new chat. The wide header keeps the toggle and `TitleBarControls`. Overview prewarms the chat on pointer enter and focus, as the old button did.
- **Footer.** The `StackedCard` with `GoogleMailCard` and `SidebarSlackCard` goes. Connections, `UpdateButton` and `WorkspaceMenu` stay.
- **Rail.** `RailContent` shows the seven tab icons, each in a `HotkeyTooltip`, then the footer (amends 0035). Under 72rem the toggle and search stay at the top (0036).
- **Tasks count.** The Tasks row shows the number of open tasks assigned to the viewer in `tabular-nums text-muted-foreground`, from the synced `task` collection. No number shows at zero.
- **Settings.** `lib/settings.ts`: Workspace gets **Frameworks** (`/settings/frameworks`). **Workspace Fields** goes. General loses `CurrencySettings` and `TrackingSettings`.

### 4.3 Overview

`/` (`routes/_authed/_workspace/index.lazy.tsx`) shows the viewer's coming tasks, their chats by day, and `NewChatForm`'s composer (ADR 0063). Chat rows have actions and a selection bar (ADR 0066). It shows no framework cards: framework scores show on the framework sheet and Settings → Frameworks.

```
Coming up                                        [<] [>]
┌────────────────────────────────────────────────────────┐
│  7  December •   ▍ Publish and approve policies        │
│     Mon            Overdue · Dec 3 · Policy · 3 records │
│ ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌ │
│  8  December     ▍ Review the vendor list              │
│     Tue            9:00 AM · Member                     │
└────────────────────────────────────────────────────────┘
Chats
Fri, Dec 4
    [□] Access review for Q4                          12:15 PM
        Vendor
[✓] [□] Vendor list review          [Private ⌄] (…)          (hovered, selected)
        Browser · Vendor
         ( 1 selected  ×   Add to folder ⌄   … )   (selection bar, over the composer)
        [ composer ........................ ]   (sticks to the bottom)
```

- **Coming up** (`components/overview/coming-up.tsx`). The viewer's open listed tasks with a due date (`isMyOpenTask`), by local due day: today, then only the days that have tasks, however far away, five days at a time (`myDatedTasks`, then `comingUp`, in `lib/overview.ts`). A kind task is one row, at its own `due_at`. `<` and `>` move by five days and show only when there is more than one page; each is disabled at its end. The first page always starts with today ("No tasks due today" when empty) and puts overdue tasks first in today's row with a destructive bar. The quiet line is the due time (not for the 23:59 default), or "Overdue" and the due day; then the source; then "N records" for a kind task. A row is a button that opens the task sheet.
- **Chats.** The chats the viewer started, by the local day of their last message, newest first (`chatDays`). A row links to `/chats/$chatId`: an icon in a 32 px square, the title, a subtitle and the time. The icon and subtitle come from the chat's kind (ADR 0064, `chatSubject`): "Evidence", "Browser", "Preview" or "Research", with the record's kind after it when the chat has a record, such as "Browser · Vendor". A chat of kind `chat` shows its record's kind, such as "Vendor", or "Chat". With no chats: "Your chats show here." Chats that teammates shared with the viewer do not show here; the viewer opens them from their share links.
- **Row controls** (ADR 0066). The checkbox, the visibility chip and the "…" button are siblings of the row's `<Link>`, never inside it. A checkbox at the left of the icon shows on row hover or focus, and shows on every row while any row is selected. At the right, on hover or focus, the visibility chip and the round "…" button replace the time. The time shows when the row is not hovered. A selected row has `bg-muted`.
- **Visibility chip.** "Private" with a lock icon, or "Shared" with a link icon, then a chevron. It opens a small menu: Private, Shared by link ("Workspace members with the link can read it") and Copy link. Private and Shared by link call `PUT /api/chats/:id/share` with `{ shared }` and wait for the txid. Copy link copies `/chats/<chatId>?workspace=<workspaceId>` at once and shares the chat when it is private; its toast waits for the share, and says the link won't open for others when the share fails.
- **Row menu.** The "…" button opens `ChatMenu`: Pin or Unpin, Move to folder, Rename…, Copy link, Stop sharing (only when shared) and Delete…. Rename… and New folder… open the shared chat dialogs (`components/chat/chat-dialogs.tsx`). Delete… asks first with `ConfirmDialog`.
- **Selection bar.** While one or more rows are selected, a `rounded-full` pill floats at the bottom centre, over the composer. It is a pattern in `packages/ui/src/patterns/`, with its copy in `ui-copy.ts`. It holds a count badge ("N selected"), × to clear the selection, Add to folder (a dropdown of the existing folders and New folder…) and a "…" menu with Pin, Copy links and Delete…. Escape clears the selection. With `prefers-reduced-motion`, the bar shows and hides without movement.
- **Bulk actions.** Pin, Add to folder and Delete never loop single-chat calls, because each call reads the same old layout and the last write wins. Pin pins every selected chat and never unpins one. Add to folder moves every selected chat in one layout save. Copy links copies all the links, one per line, at once and shares each selected chat that is private; its toast waits for the shares, and a failed share keeps the selection and says the links won't open for others. Delete… asks first with `ConfirmDialog`, then deletes all selected chats in one TanStack DB transaction (`chatsCollection(ws).delete(ids)`), removes them from the sidebar layout in one layout save, and clears the selection. The multi-chat layout helpers are pure functions in `lib/sidebar-layout.ts`, exposed on `useChats`.
- **Composer.** `ConnectedComposer` with the hint "Ask about your controls, evidence, vendors or risks." It sticks to the bottom of the scrolling page, over a fade, and keeps its draft, frameworks, permission mode and prewarm.
- **Data before render.** The route loader prewarms the chat and starts the `chat`, `task` and `framework` collections through dynamic imports. "Now" comes from `useMinuteClock`.
- **Motion.** The heading has `animate-enter`, the card `enter-delay-1`, the chats `enter-delay-2` and the composer `enter-delay-3`.

### 4.4 Tasks (`/tasks`)

- **List.** `RecordsPage` (`create="task"`) with `TasksTable`, built on `RecordTable` (`components/records/record-table.tsx`), `useListTable` and `DataTable`.
- **Columns** (each with a `kind`): Title (`select-text`, truncate), Status, Assignee (avatar and name), Due (`FormattedDate`, "Overdue" in `text-foreground font-medium`), Source (Member, Vendor scan, Pentest, Vendor report, Policy, People, Evidence, Risk, Workflow, Agent), Control (the SCF id, such as `IAC-02`), Frameworks (derived through the control's requirement links), Priority.
- **Facets.** Status, Assignee, Source, Framework, Priority. Saved views: "My open tasks" (default), "All open", "Done".
- **Row menu.** `RecordRowMenu`: Open, Assign, Set due date, Complete (member tasks only), Archive (member tasks only).
- **Bulk.** Assign, Set due date, Complete (member tasks only).
- **Sheet** (`task`, tabs: overview). `RecordHeader` with the title and the source. `RecordStats`: status, assignee, due, priority. Then the description and the links (control, evidence item, risk, source record). A hub task also shows its `closes_when` line, such as "Closes when a scan confirms the fix."
- **Hub tasks.** Complete and Archive are not shown. Assign and due date stay. A member who disagrees with a hub task changes its source: a `wont_fix` with an acceptance, a not-applicable control, or a paused evidence item.
- **Create.** ⌥⇧T opens `CreateTaskSheet` (title, description, assignee, due date, optional control).

### 4.5 People (`/people`)

- **List.** Columns: Name (avatar, `select-text`), Email, Title, Department, Manager, Employment (Employee, Contractor), Status (Joining, Active, Leaving, Left), Checks (for example "3 of 4", derived from `person_check` rows), Started. A person who is a member shows their member account's picture, the one `MemberAvatar` shows (from the synced workspace directory); anyone else shows initials. Every person mark (list, sheet, pickers, policy signatures, ⌘K, chips) resolves it the same way (`personImage` in `lib/compliance/person-image.ts`).
- **Facets.** Status, Employment, Department, Checks (complete or incomplete).
- **Sheet** (`person`, tabs: overview, checks, devices, tasks). The Checks tab lists each check kind with its state, date, expiry and proof. The Devices tab is the one list of the person's devices (9.6): People has no Devices view, and a device row opens the device sheet over the person's. Actions: Record a check, Mark as left.
- **Chips.** A hub task about a person or a vendor names it in its title ("Run a background check for Ada Park"). The Tasks list, the task sheet and ⌘K show that name as the record's chip (`RecordChip`) with its avatar or logo; the chip opens the record.
- **Create.** ⌥⇧P (P was contact; contact leaves) opens `CreatePersonSheet`: name, email, title, department, manager, employment, start date.
- **Members.** A member who joins the workspace becomes a person by email (listener `people-directory`).
- **Mark as left.** The status becomes `leaving` and the person gets a departure check. The hub opens departure tasks: revoke access, collect devices (phase 4).

### 4.6 Policies (`/policies`)

- **List.** Columns: Name, Status (Draft, In review, Published, Archived), Owner, Approver, Next review, Controls (count), Signed (for example "18 of 20", derived), Updated.
- **Sheet** (`policy`, tabs: overview, document, controls, signatures, agent). The document tab shows the published version as Markdown and the draft beside it when one exists. "Drafted for drift: Okta → Google Workspace" shows over a drift draft. Actions: Submit for review, Approve and publish (approver only), Decline.
- **Create.** ⌥⇧O opens `CreatePolicySheet`: name, owner, approver, review frequency, controls. The body starts empty or from the agent: "Draft it for me" starts a chat with the `draft-policy` skill.
- **Sign.** A member opens a published policy and presses **Acknowledge**. This writes a `policy_acknowledgement` person check.

### 4.7 Vendors (`/vendors`)

Every vendor is one kind of record. AWS, Google Workspace, GitHub, Okta and T3 Code are all rows of this list. A vendor has no type or category field.

- **List.** Columns: Name with `EntityLogo` (the logo comes through `ImageCache.logo` and the `Brand` service, as company logos do now), Criticality, Status, Owner, Review due, Report (the newest report's kind and "valid to Mar 2027"), Connection (Connected, Needs reconnect, Paused, Not connected, or empty when the vendor has no integration), Open findings, Subprocessor.
- **Facets.** Status, Criticality, Report (current, expiring, expired, none), Connection, Subprocessor.
- **Sheet** (`vendor`, tabs: overview, documents, findings, requirements, risks, agent). Documents lists each report with its period, opinion, exceptions and expiry; Upload adds one. Requirements lists the customer requirements from reports, each with its linked control and state.
- **Connect.** A vendor whose `integration` names a catalog entry (9.1) shows **Connect** in `RecordHeader`. A vendor with no entry, such as T3 Code, shows no Connect. For a `workspace` entry, only owners and admins see Connect. For a `personal` entry, each member sees "Connect your account".
- **Connection.** The overview tab shows a Connection section for each connection of the vendor:
  - the status as an icon and a word: Connected (`checkmark--outline`), Needs reconnect (`warning`), Paused (`pause--outline`), and `last_error` under Needs reconnect;
  - the account (`account_key`, such as the AWS account id) and the access (Read or Write);
  - for an entry with `scan`: **Scan every** (1 h, 6 h, 12 h, 24 h or 7 d), the last scan time and its coverage, and **Scan now**;
  - actions: **Reconnect**, **Pause** and **Disconnect** (owners and admins; Disconnect asks for a confirm).
  Owners and admins change the access and the interval. Any member presses Scan now. `RecordStats` shows "Connected · last scan 2 h ago" when the vendor has a connection.
- **Findings.** The findings tab is a `DataTable` of the vendor's `vendor_finding` rows: Severity, Check, Resource, Status, First found, Fix by, Control (the linked SCF id). Facets: Severity, Status, Control. A row opens a finding panel with the check text, the resource, the history, the control links, **Edit links** (9.1.6) and **Will not fix** (owners and admins, with the acceptance form of 4.8). The tab shows only when the vendor has a connection with `scan` or has findings.
- **Create.** ⌥⇧V opens `CreateVendorSheet`: name, website, criticality, owner, data shared, subprocessor. The service fills `integration` from the website domain (9.1.2).
- **Personal settings → Connections** (`/settings/connections`) lists the viewer's personal connections, each with a link to its vendor sheet. It also shows **Link Slack** when the workspace has a Slack connection (9.1.1). Workspace connections live only on vendor sheets.

### 4.8 Risks (`/risks`)

- **List.** Columns: Title, Category (the SCF risk group), Inherent (likelihood × impact, 1–25), Residual, Treatment (Mitigate, Accept, Transfer, Avoid, Undecided), Status (Open, Closed), Owner, Source (Member, Vendor scan, Pentest, Vendor report, Control gap), Review due, Accepted until.
- **Facets.** Status, Treatment, Category, Source, Owner.
- **Sheet** (`risk`, tabs: overview, controls, acceptances, agent). **Accept** opens a form: note, residual likelihood and impact, and expiry (at most 365 days). Only owners and admins see it.
- **Create.** ⌥⇧R opens `CreateRiskSheet`: title, description, category (optional SCF risk such as `R-AC-4`), likelihood, impact, owner, controls.

### 4.9 Frameworks and controls

- **Settings → Frameworks** (`/settings/frameworks`, `SettingsPage`). It lists the supported frameworks (section 6.5), each with **Add** for owners and admins. Adopted frameworks show their score, **Archive** and a drag handle for order. Archived frameworks show **Restore** (6.6). Custom frameworks show in Your frameworks with a "Custom ·" prefix, and Restore adopts them by key (ADR 0067).
- **SOC 2 profiles.** **Add** for SOC 2 opens a profile picker: Security (always on and locked), Availability, Confidentiality, Processing integrity and Privacy. Security alone is the default. An adopted SOC 2 row shows its profiles and an **Edit profiles** action for owners and admins.
- **Framework sheet** (`framework`, tabs: overview, requirements, controls). Overview: the score, "met of scored", controls by state, the "No control" count, and the framework's description when it has one. Requirements: a `DataTable` of requirements with code, name, score and state. A row opens a requirement panel with the requirement text, its controls and their relations, or "No control." Controls: the framework's controls, with a "Code" column. Removed requirements and links never show (ADR 0067).
- **Requirement text.** SOC 2 shows the full AICPA text of each criterion, and of each point of focus under its criterion (6.1). A requirement with `text = null` (6.3) shows its code and name only. The app shows no notice, attribution or message next to catalog text.
- **Control sheet** (`control`, tabs: overview, evidence, findings, frameworks, tasks, agent). Overview: code (the SCF id, or a custom control's code), name, description (loaded through `GET /api/controls/:id`), status, owner, weight, cadence and state. Evidence: each evidence item with its proofs; **Add proof** uploads a file or writes an attestation. Findings: the control's signals with source, outcome, severity and fix-by. Frameworks: each requirement that maps the control, with its relation.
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
| `comp__` tools for companies, contacts, deals, activity, mail, people search, intel and fields | Not listed by the gateway (`compTools` stops registering them) |
| Presets `research-*`, `fill-field`, `sync-*` | Archived in every workspace; the definitions move to `RETIRED_PRESETS`; `SYSTEM_PRESETS` holds only the system checks (10.1, ADR 0057) |
| `mailbox.sync_due` | `WorkflowEngine.ts` stops emitting it |
| Tables and API services | Stay, with no route from the web app |

`memoryTargets` in `components/shell/record-sheets.tsx` and `MemoryTarget` in `lib/memory.ts` become optional per kind: no new kind has a Knowledge tab in phase 1. Workspace memory stays.

### 4.11 Rules for every list and sheet

- Lists follow the contacts template: `components/contacts/contacts-table.tsx` with `createListSearchParams` facets, `RecordTable` props and list keys (`use-list-keys.ts`).
- Sheets mount once in `components/shell/record-sheets.tsx`. Type checks force a `sheets` entry, a `byKind` ⌘K source (`lib/record-search.ts`) and a `recordPages` entry (`command-palette.tsx`) for each new kind.
- Create sheets mount once in `components/shell/create-sheets.tsx` with `?create=<kind>`.
- Inline editors come from `components/records/detail-fields.tsx`. Field rules and normalisers for each kind live in `@comp/core/records` (`task.ts`, `person.ts`, `policy.ts`, `vendor.ts`, `risk.ts`), used by the API and the editors.
- Writes are optimistic through `syncedRecords` and wait for the txid.
- CRM content (names, titles, emails, notes, control text) is `select-text`.

## 5. Data model

Write every table in `packages/core/src/prisma/contract.prisma` with the `prisma-8` skill, then emit the contract and add a migration under `packages/core/migrations/app/`. Columns are snake_case through `@map`. Values with a fixed set are `text` with the rules in `@comp/core` or `@comp/compliance`, not Postgres enums (ADR 0023). Every workspace table has `workspace_id` with a cascade foreign key to `workspace`.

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
  text_source         strm | aicpa: where name and text come from (6.1)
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

A row with `source = catalog` is copied from the catalog by adoption. A row with `source = custom` comes from a member or the agent (ADR 0067). `edited_at` marks a catalog row that a member or the agent changed, and `removed_at` marks a removed requirement or link. Adoption never overwrites an edited row and never brings back a removed one (6.6).

```
framework                   prefix frm
  id, workspace_id
  source              catalog | custom
  release_id          null for a custom framework (CHECK: set exactly when source = catalog)
  key                 product key from @comp/compliance/frameworks, such as 'soc2', or 'custom-<slug>' (never changes)
  fdis                text[]: the FDIs it copies ('general-iso-27001-2022', 'general-iso-27002-2022'); empty for a custom framework
  name
  description         null until a member or the agent writes one
  score_unit          leaf | criterion; a custom framework is leaf
  profiles            text[]: SOC 2 trust services criteria in scope; always holds 'security'; empty for other frameworks
  status              active | archived
  sort                int
  adopted_by_id, adopted_at, archived_at
  unique (workspace_id, key)

requirement                 prefix req
  id, workspace_id, framework_id
  source              catalog | custom
  catalog_id          scf_requirement.id; null for a custom requirement (CHECK: set exactly when source = catalog)
  code                display code ('CC6.1', 'A.5.15'); a new or changed code is unique among the framework's live requirements (service check)
  name, text
  parent_code
  sort
  mapped              bool: live, with at least one live link (rescoreFramework, 7.3)
  scored              bool: counts in the score (section 7.3)
  edited_at           a member or the agent changed code, name, text or parent_code
  removed_at          removed; its live links are removed with the same time
  unique (framework_id, catalog_id)   nulls are distinct

requirement_control         @@id(requirement_id, control_id); exemption
  workspace_id, requirement_id, control_id
  relationship, strength (after clamp, section 6.3; CHECK 1 to 10; a custom link defaults to equal, 10)
  source              catalog | custom
  edited_at           a member or the agent changed the relationship or strength of a catalog link
  removed_at          unlinked

control                     prefix ctl
  id, workspace_id
  source              catalog | custom
  release_id          null for a custom control (CHECK: set exactly when source = catalog)
  scf_id              the control's code: 'IAC-02', or a custom code such as 'CUSTOM-1' that never has the shape of an SCF id
  domain_code         an SCF domain code, or 'CUSTOM'
  name, description, question
  weight, cadence     weight CHECK 1 to 10; a custom control defaults to 5
  edited_at           a member or the agent changed name, description, question, weight or cadence of a catalog control
  status              not_started | in_progress | implemented | inherited | not_applicable   (member)
  not_applicable_reason
  owner_user_id       null fk user                                                           (member)
  notes                                                                                      (member)
  in_scope            bool: an active framework maps it                                      (hub)
  state               passing | failing | incomplete | accepted | not_applicable             (hub, 7.0)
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
  source              catalog | custom
  code                'E-AST-13', 'ATT-<scf id>' for an attestation item, or 'E-<domain>-C<n>' for a custom item
  name, description
  frequency           once | monthly | quarterly | semi_annual | yearly
  edited_at           a member or the agent changed name, description or frequency of a catalog item
  owner_user_id
  automation_paused_at                                    (member)
  not_applicable_reason                                   (member)
  status              current | due_soon | expired | none (hub, 7.0)
  valid_until                                             (hub, 7.0)
  unique (workspace_id, code)

evidence_control            @@id(evidence_id, control_id); exemption
  workspace_id, evidence_id, control_id
                      an unlink deletes the row; adoption links an item and a control only when its copy created one of them (6.6)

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
  source_kind         the SourceKind of its adapter (8.10): workforce | policy | vendor | risk_register
                      | risk_acceptance in phase 1; vendor_finding | vendor_requirement in phase 2;
                      pentest_run | pentest_finding in phase 3; device in phase 4
  source_id
  linked_by           jev | rule | member (copied from the link)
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

source_control_link         unique key below; exemption; written only by LinkWriter
  workspace_id
  source_kind         a SourceKind whose adapter has links.by = "jev"
  source_id
  scf_control_id
  linked_by           jev | rule | member
  confidence          real, null unless jev
  evidence_code       the ERL item of the control that the source proves, picked by Jev or a member; or null
  removed_at          a member removed the link; Jev never adds it again
  created_at, updated_at
  unique (workspace_id, source_kind, source_id, scf_control_id)
```

Jev adapters read their links from `source_control_link`. `SignalWriter` copies `linked_by` and the confidence into `control_signal`, and it never writes link rows.

**Tasks**

```
task                        prefix tsk
  id, workspace_id
  title, description  (at most 4 KB)
  status              open | in_progress | done | canceled
  priority            urgent | high | normal | low
  assignee_user_id, due_at
  producer            member | agent | workflow | hub:<listener>
  subject_ref         a rule prefix and ids for hub tasks (8.4.1); null for member tasks
  closes_when         text shown on the sheet
  control_id, evidence_id, risk_id, person_id, vendor_id, policy_id   (all null fk)
  framework_id, requirement_id   (null fk, ADR 0067); a requirement alone sets its framework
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
  evidence_code       the ERL item that the published policy proves (such as 'E-GOV-01.16'), or null
```

**Vendors**

```
vendor                      prefix vnd
  id, workspace_id
  name, domain, logo
  integration         null, or a catalog id or 'custom:<connectorId>' from @comp/integrations (9.1.2)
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
  status              open | met | not_applicable
  decided_by_id, decided_at
  (its control link is a `source_control_link` row with source_kind = vendor_requirement)

connection                  prefix cnx; the existing table, changed in phase 2 (9.1.3)
  id, workspace_id
  vendor_id           fk vendor, cascade
  integration         catalog id or 'custom:<connectorId>'
  user_id             null for a workspace connection; the member for a personal connection
  key                 tool prefix: the integration id, or '<integration>-<n>' for a second account
  account_key         '' by default; the AWS account id, for example
  access              read | write
  status              active | needs_reconnect | paused
  last_error          at most 300 characters
  credentials         sealed, tagged by connect method; never synced
  scan_interval_minutes   null when the entry has no scan; default 1440; check 60..43200
  next_scan_at, last_scan_at
  connected_by_id     null fk user, set null on delete
  created_at, updated_at
  unique (workspace_id, key) where user_id is null
  unique (workspace_id, user_id, integration) where user_id is not null
  unique (workspace_id, vendor_id, account_key) where user_id is null
  index  (next_scan_at) where status = 'active' and scan_interval_minutes is not null

slack_member                no prefix (phase 2); never synced
  workspace_id, user_id     the member; a lookup joins `member`, as now
  team_id, slack_user_id
  created_at
  unique (team_id, slack_user_id)

vendor_scan                 prefix vsc (phase 2)
  id, workspace_id, vendor_id
  connection_id       null fk connection, set null on delete
  trigger             schedule | manual | connect
  status              queued | running | importing | done | failed
  coverage            full | partial | null
  found, reopened, fixed      int counts
  leased_until
  error_code          a fixed code; error at most 300 characters
  created_at, started_at, finished_at
  unique (connection_id) where status in ('queued','running','importing')

vendor_finding              prefix vfd (phase 2)
  id, workspace_id, vendor_id
  connection_id       null fk connection, set null on delete
  fingerprint         sha256 of provider|account|region or 'global'|check id|resource id
  provider, account_key, region
  check_id, check_title, service, resource_id, resource_kind
  severity            critical | high | medium | low | info
  status              open | in_progress | resolved | false_positive | wont_fix
  resolved_by         member | not_found | null
  suppressed, suppression_reason
  verified_absent, verified_at, verified_scan_id
  fix_applied_at
  first_found_at, last_seen_at, last_scan_id
  risk_id             null fk risk
  details             jsonb: the Prowler result; never synced
  unique (workspace_id, fingerprint)
```

**Risks**

```
risk                        prefix rsk
  id, workspace_id
  title, description
  scf_risk_id         'R-AC-4', or null
  category
  source_kind         member | vendor_finding | pentest_finding | vendor_document | control_gap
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

policy_drift                @@id(policy_id, fact); exemption; never synced (phase 3, 9.4)
  workspace_id, policy_id, fact
  status              open | resolved
  observed_hash       the tools in use at the newest detection
  detections          how many times the fact has drifted, in each detection's dedupe key
  detected_at, resolved_at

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

`sidebar.pinned` keeps its shape. The web app drops `page:` keys when it reads them. The server decodes them for one more release (section 4.2).

### 5.4 ID prefixes and exemptions

Add to `ID_PREFIXES` in `packages/core/src/ids/index.ts` (keys are table names; none collides): `framework: "frm"`, `requirement: "req"`, `control: "ctl"`, `evidence: "evd"`, `evidence_proof: "prf"`, `control_signal: "sgl"`, `task: "tsk"`, `person: "psn"`, `person_check: "pck"`, `policy: "pol"`, `policy_version: "plv"`, `vendor: "vnd"`, `vendor_document: "vdc"`, `vendor_requirement: "vrq"`, `risk: "rsk"`, `risk_acceptance: "rac"`, `hub_delivery: "hdl"`, `trust_claim: "tcl"`. `connection` keeps `cnx`. Later phases add `vendor_scan: "vsc"`, `vendor_finding: "vfd"`, `pentest_run: "ptr"`, `pentest_finding: "ptf"`, `device: "dev"`.

Add to `ID_EXEMPTIONS`: every `scf_*` table ("global catalog keyed by release and SCF id"), `requirement_control`, `evidence_control`, `policy_control`, `risk_control` ("a join row keyed by its two ids"), `source_control_link` ("one row per source and SCF control"), `hub_listener_state` ("one row per workspace and listener"), `policy_drift` ("one row per policy and fact"), `slack_member` ("one row per linked Slack user") and `framework_score_day` ("one row per framework and day").

### 5.5 Electric shapes

Each shape is a `SyncSpec` in `apps/api/src/http/sync-proxy.ts`, registered in the `synced` array of `apps/api/src/http/routes.ts`, with a `*_SYNC_PATH` constant in `packages/core/src/api/index.ts`. Every `where` is `workspace_id = $1`. The one exception is `connection`: `workspace_id = $1 AND (user_id IS NULL OR user_id = $2)`, so a member sees workspace connections and only their own personal ones. It replaces today's `connectionsSync`.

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
| `/api/shapes/source-control-links` (phase 2) | `source_control_link` | — | `readOnly` |
| `/api/shapes/connections` (phase 2) | `connection` | `credentials` | `readOnly` |
| `/api/shapes/vendor-scans` (phase 2) | `vendor_scan` | — | `readOnly` |
| `/api/shapes/vendor-findings` (phase 2) | `vendor_finding` | `details` | `readOnly` |

- `scf_*`, `hub_delivery`, `hub_listener_state`, `policy_drift` and `workflow_event` never sync.
- Every collection goes through `perWorkspace` (`readOnly` wraps it) and registers with `releaseSynced`. Loaders start them through a dynamic import, so TanStack DB stays out of cold entry.
- Text that is left out loads on demand through the API: `GET /api/controls/:id`, `GET /api/requirements/:id`, `GET /api/policies/:id/versions/:versionId`, and file reads (section 12).
- Size for a workspace with the four phase 1 frameworks: 535 controls, 1,297 requirements and about 2,760 requirement links (section 6.5).

### 5.6 One writer per derived column

`apps/api/src/services/hub/writers/columns.ts` lists every SQL statement that writes a hub column, as `workflow-draft-columns.ts` does for ADR 0042. `writers/columns.test.ts` fails when any other file in `apps/api/src` writes them:

- `control`: `in_scope`, `state`, `evidence_status`, `evidence_due_at`, `open_signals`, `blocking_signals`, `accepted_until`, `state_changed_at` (`ControlStateWriter`)
- `evidence`: `status`, `valid_until` (`ControlStateWriter`)
- `control_signal`: every column (`SignalWriter`)
- `source_control_link`: every column (`LinkWriter`)
- `evidence_proof` rows with `origin_kind = 'signal'` (`EvidenceWriter`)
- `task` rows with `producer LIKE 'hub:%'` (`TaskWriter`)
- `risk` rows with `source_kind <> 'member'`, and `risk_control` rows with `source = 'hub'` (`RiskWriter`)
- `trust_claim` (`TrustWriter`) and `framework_score_day` (`ScoreWriter`)
- `policy_drift`: every column (`writePolicyDrift`, called only by the `policy-drift` listener)

An API service that must write these rows calls the writer as a library function in its own transaction. The test allows these calls. Two services do it: the vendor finding `wont_fix` call (9.1.6) calls `RiskWriter.ensureForSource`, and member link edits call `LinkWriter` (9.1.6).

## 6. SCF and STRM import

### 6.1 Sources

- The SCF 2026.3 workbook and the 268 STRM 2026.3 workbooks go in `packages/compliance/sources/scf/2026.3/` and `packages/compliance/sources/strm/2026.3/`, as comp-neo keeps them in `packages/frameworks/sources`.
- `sources/manifest.json` records the SHA-256 of every file. Validation checks it.
- The AICPA Trust Services Criteria text goes in `packages/compliance/sources/aicpa/tsc-2017.json`. It is an array of `{ id, name, text }`, one entry for each of the 400 SOC 2 requirements: 69 criteria and 331 points of focus. Each `id` is the STRM FDE #, such as `CC6.1` or `CC6.1-POF3`. The manifest records its SHA-256, as for the workbooks.
- STRM file names are `scf-strm-<FDI>.xlsx`. Two FDIs have no file: `general-nist-800-53-r4` and `general-shared-assessments-sig-2025`.

### 6.2 Pipeline

Port comp-neo's `packages/frameworks/src/import` (generator) and `src/importer` (Postgres publish) into `packages/compliance/catalog/`:

1. **Read.** `exceljs` as a devDependency, the document reader (not the stream reader), as comp-neo does. Read the SCF sheets `SCF 2026.3`, `SCF Domains & Principles`, `Focal Documents (FD)`, `Evidence Request List 2026.3`, `Assessment Objectives 2026.3`, `Risk Catalog`, `Threat Catalog` and `READ THIS`. Read only the first sheet of each STRM file. Read `sources/aicpa/tsc-2017.json` and decode it with an Effect `Schema`.
2. **Parse by position.** STRM rows 1 to 3 hold metadata, row 5 is the header, and data starts at row 6. Columns A to K are FDE #, FDE name, FDE text, rationale, relationship, SCF name, SCF #, SCF description, strength, notes and legacy SCF #. Check the header names against the known variants; fail on an unknown header with file, sheet and row.
3. **Normalise** (section 6.3). Write `catalog/out/2026.3/*.json` (gitignored) and a committed `data.lock.json` with counts and fingerprints.
4. **Validate.** Every SCF # in every STRM row exists in the release. Counts match section 6.5. Every SOC 2 requirement has a name and text from the AICPA file, and every AICPA entry matches a SOC 2 FDE #. Two fresh imports give the same lock.
5. **Publish.** `bun run catalog:load --release scf-2026.3-strm-2026.3-r1`. One transaction inserts parents first in batches of 500, checks counts, then sets `status = published`. A retry with the same manifest and importer version verifies and writes nothing. A changed manifest under the same release id fails.
6. **Turbo.** Add `@comp/compliance#catalog:load` after `@comp/core#db:migrate` in the dev graph. Deploys run it after the migration. It refuses a non-local host unless `ALLOW_REMOTE_MIGRATE=1`, as `db:migrate` does.

### 6.3 Data rules

| Case | Rule |
|---|---|
| Header variants (`FDE#`, `Legecy SCF #`, a trailing glyph, subtitles) | Parse by position; accept the known variants only |
| FDE text that starts with "For specific requirement details, buy a licensed copy" (every row of 19 files, 6,063 rows, including SOC 2 and both ISO 27001:2022 files) | Store `text = null`. Never store or show this sentence |
| SOC 2 (`general-aicpa-tsc-2017`) | Take `name` and `text` from `sources/aicpa/tsc-2017.json` by FDE #, and set `text_source = aicpa`. The STRM `FDE Name` of each criterion row is `N/A` |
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
- A workspace pins one release per catalog framework (`framework.release_id`) and one per catalog control (`control.release_id`). Adoption uses the newest published release. A custom framework or control has no release (ADR 0067).
- The hub's catalog release (`workspaceRelease`, for Jev candidates and vendor-finding links) is the release of the newest active catalog framework. Custom frameworks never count.
- A later job moves a workspace to a new release. It must map old ids through `scf_control_alias`, never by name. 2026.3 renumbered 1,457 controls, and 700 legacy ids now name a different control. Like adoption, it must never overwrite an edited row or bring back a removed one (6.6).

### 6.5 Frameworks that ship first

`packages/compliance/src/frameworks.ts` holds the supported frameworks:

```ts
export const FRAMEWORKS = [
  { key: "soc2", name: "SOC 2", fdis: ["general-aicpa-tsc-2017"], scoreUnit: "criterion", profiles: { security: "CC", availability: "A1", confidentiality: "C1", processing_integrity: "PI1", privacy: "P" } },
  { key: "iso27001", name: "ISO 27001:2022", fdis: ["general-iso-27001-2022", "general-iso-27002-2022"], scoreUnit: "leaf", codePrefix: { "general-iso-27002-2022": "A." } },
  { key: "hipaa-security", name: "HIPAA Security Rule", fdis: ["usa-federal-law-hipaa-security-rule-2013"], scoreUnit: "leaf" },
  { key: "gdpr", name: "GDPR", fdis: ["emea-eu-gdpr-2016"], scoreUnit: "leaf" },
] as const satisfies readonly SupportedFramework[];
```

Phase 1 counts (from the 2026.3 files; "mapped" means at least one real link):

| Framework | FDI | Rows | Requirements | Mapped | Scored | SCF controls | Equal / Subset / Intersects / None |
|---|---|---|---|---|---|---|---|
| SOC 2 | `general-aicpa-tsc-2017` | 1,470 | 400 (69 criteria, 331 points of focus) | 399 | 33 to 69 criteria (by profile) | 407 (288 through criteria rows) | 29 / 90 / 1,350 / 1 |
| ISO 27001:2022 clauses | `general-iso-27001-2022` | 329 | 161 | 148 | 122 leaves | 51 | 0 / 60 / 256 / 13 |
| ISO 27001:2022 Annex A | `general-iso-27002-2022` | 515 | 106 | 96 | 96 leaves | 314 | 17 / 53 / 435 / 10 |
| HIPAA Security Rule | `usa-federal-law-hipaa-security-rule-2013` | 270 | 131 | 87 | 87 leaves | 137 | 20 / 74 / 132 / 44 |
| GDPR | `emea-eu-gdpr-2016` | 513 | 499 | 228 | 212 leaves | 43 | 2 / 52 / 188 / 271 |

- ISO 27001:2022 as one framework touches 328 SCF controls. SOC 2 and ISO 27001 together touch 506. All four phase 1 frameworks together touch 535.
- SOC 2 scores its criteria with their own rows. Points of focus (`CC6.1-POF3`) show under their criterion as guidance and do not count. The 119 controls that only points of focus reach still get evidence and tasks.
- SOC 2 has 69 criteria in five profiles. Security is the CC series (33 criteria) and is always on. Availability is `A1` (3), confidentiality is `C1` (2), processing integrity is `PI1` (5) and privacy is `P` (26). `framework.profiles` holds the chosen profiles. A criterion outside them has `scored = false`.
- In SOC 2, every Intersects With row has strength 5. In ISO 27001:2022, all but two do: one at 8 in the clauses and one at 3 in Annex A. So the SCF weight sets the rank there.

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

A workspace can also hold **custom frameworks** that are not `FRAMEWORKS` entries. The agent creates them with `comp__create_framework` (ADR 0067, section 11). They have no release and no focal documents, a key `custom-<slug>`, and the `leaf` score unit.

### 6.6 Adoption

`Compliance.adoptFramework(workspaceId, key, profiles?)` (owners and admins) runs in one `transactWithTxid` and takes the workspace advisory lock:

1. Insert `framework` (`frm_…`, `status = active`, `sort` = last). For SOC 2, `profiles` is the picked set plus `security`. For other frameworks, it is empty.
2. Copy each `scf_requirement` of its FDIs into `requirement`, with the display code (`codePrefix`) and `parent_code` from the framework's code rule. The upsert updates only a row with no `edited_at`, and never changes `removed_at` or `source`.
3. Upsert a `control` row for each SCF control that a link reaches (`unique (workspace_id, scf_id)`). An existing row keeps its status, owner and notes. Never overwrite member edits, as comp-neo's `copyFrameworks` does not. The upsert updates only a catalog row with no `edited_at`, so adopting another framework that maps the same control keeps its edits.
4. Insert the `requirement_control` rows, except for removed requirements. The upsert updates only a catalog link with no `edited_at` and no `removed_at`, so an unlink stays.
5. Upsert `evidence` rows: the ERL items of each control (`scf_evidence_request_control`), and one `ATT-<scf id>` attestation item for a control with no ERL item, built from the control question. Frequency follows the shortest cadence of its controls: annual → `yearly`, semi-annual → `semi_annual`, quarterly → `quarterly`. The upsert updates only a catalog item with no `edited_at`. An `evidence_control` row is added only when this copy created the item or the control, because an unlink deletes that row and must stay. Steps 3 and 5 are one function, `copyCatalogControls`, which `comp__link_controls` also uses to pull in an SCF control.
6. Run `rescoreFramework`, which sets `mapped` and `scored` for every requirement (7.3). For SOC 2, a criterion whose code prefix is not in `profiles` gets `scored = false`. The prefixes are `CC` (security), `A1` (availability), `C1` (confidentiality), `PI1` (processing integrity) and `P` (privacy). Test `PI1` before `P`.
7. Emit `framework.adopted` (`dedupe_key` `adopt:<frameworkId>:<adoptedAt>`).

Archive sets `status = archived` and `archived_at`, and emits `framework.archived`. Rows stay. `control-state` sets `in_scope = false` on controls that no active framework maps.

**Restore.** `adoptFramework` on a key that has an archived row restores that row. It does not insert a new one, because of `unique (workspace_id, key)`. It sets `status = active`, `archived_at = null` and a new `adopted_at`. It then runs steps 2 to 6 against the newest published release: it upserts requirements, controls, links and evidence, and it keeps edits and removals. Step 7 emits `framework.adopted` with the new `adopted_at` in the dedupe key. Adopt on an active key fails with `AlreadyAdopted`.

A custom framework is restored the same way, by its `custom-<slug>` key: adopt sets it active, copies nothing, rescores it and emits `framework.adopted`.

**Profiles.** `PATCH /api/frameworks/:id { profiles }` (owners and admins, SOC 2 only) sets `profiles` and runs `rescoreFramework` in one transaction. It emits no event: the score reads `scored` in render, and the next `framework_score_day` row shows the change.

**Structure edits** (ADR 0067). Owners and admins change a framework's structure through the `Structure` service (`apps/api/src/domains/structure/`), which the agent's tools call (section 11). It creates custom frameworks, controls and evidence items; adds, changes, removes and restores requirements on any framework; links and unlinks controls; and changes catalog controls and evidence items in place. Each write runs `requireManager`, records its event in the same transaction (8.2), locks the controls it touches, runs `rescoreFramework` and then `recomputeControls` as a library call (5.6). Nothing is hard deleted: removing a requirement marks it and its live links with the same `removed_at`, and a restore clears both. A write to an archived framework fails. The details are in `.scratch/custom-frameworks/spec.md`.

## 7. Score

`packages/compliance/src/score.ts` (client-safe, pure). The browser, the API tools and `ScoreWriter` call the same functions.

### 7.0 Derived state

`ControlStateWriter.recompute` writes these columns. The rules are pure functions in `packages/compliance/src/state.ts`, so tests and the browser use the same rules.

**Terms**

- A **counting proof** is an `evidence_proof` row with `revoked_at` empty and `valid_until` empty or later than now. Only an item with frequency `once` takes proofs with no `valid_until`. A member proof gets `valid_until = collected_at` plus one frequency period. A signal proof takes `validUntil` from its draft, or `collected_at` plus the control cadence.
- A **counting check** is a `person_check` row with status `passed` or `exempt`, and `valid_until` empty or later than now.
- The **window** of an item is 30 days for `yearly`, 21 for `semi_annual`, 14 for `quarterly`, 7 for `monthly` and none for `once`.
- An item is **applicable** when `not_applicable_reason` is empty. A paused item (`automation_paused_at`) is still applicable, and its member proofs count. The hub writes no signal proof to it and opens no Evidence due task for it.

**`evidence.valid_until` and `evidence.status`** (first row that matches)

| Case | `status` | `valid_until` |
|---|---|---|
| No proof that is not revoked | `none` | null |
| Proofs that are not revoked, but none counts | `expired` | the latest `valid_until` of those proofs |
| A counting proof with no `valid_until` | `current` | null |
| The latest counting `valid_until` minus the window is now or earlier | `due_soon` | that `valid_until` |
| Otherwise | `current` | the latest counting `valid_until` |

**Control columns**

| Column | Rule |
|---|---|
| `evidence_status` | Over the applicable items of the control: `none` when every item is `none`; `incomplete` when any item is `none` or `expired`; `due_soon` when any item is `due_soon`; otherwise `current`. A control with no applicable item is `current`, because it needs no proof. |
| `evidence_due_at` | The earliest `valid_until` of its applicable items that are `current` or `due_soon`; null when there is none |
| `open_signals` | Signals with `outcome = fail` for the workspace and `scf_id` |
| `blocking_signals` | Of those, signals with severity `high` or `critical` and `fix_by` at or before now. An `accepted` signal is never open and never blocks. |
| `accepted_until` | The latest `expires_at` of an acceptance that is not revoked and not expired, on a risk that `risk_control` links to the control; null when there is none |
| `in_scope` | A live `requirement_control` row of a live requirement of an active framework links the control. Removed links and removed requirements never count (ADR 0067) |

**`control.state`** (first row that matches). The status credit is the credit of 7.1 before the `blocking_signals` cap.

| Case | `state` |
|---|---|
| `status = not_applicable` | `not_applicable` |
| `blocking_signals > 0` | `failing` |
| Status credit 1, `open_signals = 0`, and at least one `accepted` signal | `accepted` |
| Status credit 1 and `open_signals = 0` | `passing` |
| Otherwise | `incomplete` |

A fail signal before its fix-by date makes the state `incomplete`, not `failing`. `state_changed_at` changes only when `state` changes.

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

An accepted signal never blocks (7.0), so an acceptance removes the cap. The control keeps its status credit. `accepted_until` never changes `s_c`, so an acceptance cannot raise a control above its status credit.

### 7.2 Requirement score

For requirement `r`, take each live link (no `removed_at`) to a control that is not `not_applicable`. Each link has the factor `k = strength × weight_c`.

```
S_r = Σ k · s_c / Σ k
```

- A requirement whose links all point to not-applicable controls is **not applicable** and is not scored.
- A requirement is **met** when `S_r ≥ 0.95` and every Equal or Subset Of link to an applicable control has `s_c = 1`. A link to a not-applicable control leaves the met rule, as it leaves the sums.

### 7.3 Framework score

The scored set is the framework's requirements with `scored = true`, `mapped = true`, and not "not applicable". For a `leaf` framework, `scored` is true for a mapped requirement that is not the parent of another mapped requirement. For SOC 2 (`criterion`), it is true for criteria (codes without `-POF`) in the chosen profiles (6.6). A custom framework scores by `leaf`.

`rescoreFramework` (`apps/api/src/domains/compliance/rescore-pg.ts`) sets both columns after adoption, a profile change and every structure edit (ADR 0067). `mapped` is true when the requirement is live and has at least one live link. A removed requirement has `mapped = false` and `scored = false`. `scored` comes from `scoredRequirementIds` over the live requirements, with each parent found by `parent_code` among them. The score itself skips removed requirements and removed links: a removed link earns nothing, and a removed requirement counts neither in the score nor as unmapped. `frameworkScoreIn`, `weakest`, the web score and the framework sheet all apply this rule.

```
w_r = max(weight_c) over r's applicable links
F   = Σ w_r · S_r / Σ w_r
percent = round(100 · F), but at most 99 while any scored requirement is not met
```

When the scored set is empty, `F` and `percent` are null. The card then shows "No applicable requirements", not 0% and not 100% (4.3). This occurs when every requirement is unmapped or not applicable, for example after members mark every control of the framework not applicable. `framework_score_day` stores `percent = null` for that day.

The card shows `percent` and "met of scored". Requirements with `mapped = false` show as "No control" and do not count.

### 7.4 Worked examples

Real STRM rows from the 2026.3 files.

**SOC 2, three criteria.** Every row has strength 5, so `k = 5 × weight`.

- **CC6.1** links 28 controls. Their weights sum to 266, so `Σk = 1,330`. CRY-09 (weight 9) and NET-06.1 (weight 9) are not started: `S = (1,330 − 45 − 45) / 1,330 = 1,240 / 1,330 = 0.932`.
- **CC6.2** links IAC-04, IAC-04.1 and IAC-12, all weight 10 (`k = 50` each). IAC-04 is implemented with current evidence (1), IAC-04.1 is in progress (0.5), and IAC-12 is not started (0): `S = (50 + 25 + 0) / 150 = 0.500`.
- **CC7.2** links 16 controls with `Σk = 680`. MON-16 (10) and NET-32 (8) are not started, and MON-26 (5) is in progress: `S = (680 − 50 − 40 − 12.5) / 680 = 577.5 / 680 = 0.849`.
- Take these three criteria alone. Each has `w_r = 10`, so `F = (0.932 + 0.500 + 0.849) / 3 = 0.761`: **76%**, with 0 of 3 met.

Now an AWS scan finds a critical finding that Jev links to IAC-04, and its fix-by date passes. IAC-04 gets `blocking_signals = 1`, so `s_c` drops to 0.5. CC6.2 becomes `(25 + 25 + 0) / 150 = 0.333`, and `F = (0.932 + 0.333 + 0.849) / 3 = 0.705`: **70%**. Every other framework that links IAC-04 drops at the same time. When an owner accepts the risk until a date, the signal becomes `accepted` and stops blocking. IAC-04 goes back to its status credit of 1, its state becomes `accepted`, and the score goes back to **76%**. When the acceptance expires, the signal fails again and the score goes back to 70%.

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
- PES controls `not_applicable`: they leave the sums and the met rule, so only the IAC-02 anchor counts. `S = 365 / 390 = 0.936`. Not met (under 0.95).
- PES controls `not_applicable` and IAC-10 implemented with current evidence: `S = 390 / 390 = 1`, and the IAC-02 anchor is at 1. **Met.**
- Every control of the requirement `not_applicable`: the requirement is not applicable and leaves the scored set. When no scored requirement is left, the framework card shows "No applicable requirements".

### 7.5 Where the score is computed

- **Browser.** Overview and the framework sheet call `frameworkScore()` on synced rows in render. ADR 0023's rule holds: no live score is stored.
- **API.** `comp__get_framework_score` and `ScoreWriter` call the same function on rows read in a transaction.
- **History.** `ScoreWriter` writes one `framework_score_day` row per framework per day on `workspace.day_closed`, and one on `framework.adopted`. Trends read these rows (phase 2).

## 8. The hub

### 8.1 Flow

```
API write (RecordTx) ── tx.event({ type, subjectId, payload, dedupeKey }) ─▶ workflow_event
   └ after commit: Hub.wake()  → hub queue: dispatch (dedupe "dispatch", keepLastIfActive)

dispatch (one transaction per page of 100, at most 20 pages)
   SELECT … FROM workflow_event WHERE processed_at IS NULL ORDER BY occurred_at FOR UPDATE SKIP LOCKED
   ├ workflow runs: planEvent (workflow-plan.ts) → insertRunRows, ON CONFLICT (event_id, trigger_id);
   │                it skips definitions with a built-in step (ADR 0057)
   ├ hub deliveries: one row per listener whose events include the type, ON CONFLICT (event_id, listener);
   │                 `paused` while the workspace's `check:<listener>` workflow is paused
   ├ check runs: planCheckRun → one workflow_run (driver `hub`) per delivery, ON CONFLICT (event_id, trigger_id);
   │             hub_delivery.run_id = that run (none while the workspace has no check workflow yet)
   └ UPDATE workflow_event SET processed_at = now()
   after commit: WorkflowQueue `run` jobs (only when the engine is on);
                 hub `deliver` jobs (dedupe per listener, workspace and subject, delay 1 s)

deliver (listener L, workspace W, subject S)
   claim tx:  pg_advisory_xact_lock(hashtextextended('L:W:S', 0))
              check:L of W paused → its pending rows become paused; idle
              take pending rows of (L, W, S) oldest first, stop at the first row in backoff,
              skip when a row of (L, W, S) runs with a live lease; set running, lease 5 min, attempts + 1;
              their runs and built-in steps → running
   prepare:   outside a transaction (Jev, agent, storage)
   apply tx:  L.apply(events, prepared, ctx) + UPDATE hub_delivery SET status = 'done'
              + built-in step succeeded with the CheckSummary; run succeeded, or queued with driver `engine`
                when the version has added steps (suspended: added steps skipped, run succeeded)
   after commit: a WorkflowQueue `run` job per handed-off run (engine on)
   on error:  pending with backoff, or failed after 8 attempts; a delayed deliver job at next_attempt_at
              (agent_off: pending, no attempt counted, 8.7); runs waiting, or failed with the rows
```

`dispatch` and its minute scheduler move from the `workflows` queue (`workflow-bullmq.ts`) to the `hub` queue. Today `planEvent` is a closure inside `makeWorkflowEngine`, and that engine exists only with `AGENT_PROXY_SECRET`. The hub dispatches without the secret, so these steps come first:

1. **Plan module.** Move `planEvent` and `stepRows` from `workflow-engine.ts` into a pure module, `apps/api/src/services/workflow-plan.ts`. It takes `newId` as an argument and uses `decodeVersion`, `matchTriggers` and `subjectDedupeKey` as now. Export `insertRunRows` from the workflow store.
2. **Claim.** `claimEvents` moves from `workflow-store-pg.ts` to `hub/hub-store-pg.ts`. It calls the plan module and `insertRunRows`, and it inserts the deliveries in the same transaction.
3. **Queue.** A small `WorkflowQueue` service (`apps/api/src/services/WorkflowQueue.ts`) owns the `workflows` queue and its jobs (`run`, `wake`; `provision` moves to the `hub` queue, ADR 0057). It takes them from `WorkflowEvents`. `Hub` and `WorkflowEngine` both use it, and `WorkflowEngine` reads `jobs` from it, not from `events.jobs`. After its claim commits, the hub adds a `run` job for each new run.
4. **Engine off.** Without `AGENT_PROXY_SECRET`, dispatch still inserts the run rows, and it adds no `run` job. The runs stay `queued`. When the engine starts, its reaper finds queued runs with no job (`LOST_RUN_MS`) and queues them. It does the same now for a run whose job failed to queue.
5. **Research mirror.** `mirrorWithoutRun` and `mirrorOneWithoutRun` go with the research presets (0053). Dispatch does nothing else after its claim.

`WorkflowEvents` (`apps/api/src/services/WorkflowEvents.ts`) becomes `Hub` (`apps/api/src/services/hub/Hub.ts`), with the same `record`, `recordNow` and `wake`, and without `jobs` and `queue`. `RecordTx.event` (`record-store.ts`) calls it.

**Runs of system checks** (ADR 0057). Each delivery is one run of the workspace's `check:<listener>` workflow, written in the same transactions as its `hub_delivery` row (section 10 has the status table). `workflow_run.driver` says who moves a run: `hub` until its built-in step ends, then `engine` for the steps an owner added. The engine reads only `driver = 'engine'` runs.

### 8.2 Event catalog

The catalog moves to `packages/core/src/events/catalog.ts` (new subpath `@comp/core/events`, client-safe). `@comp/workflows/events` re-exports `EVENT_TYPES`, `EVENT_SUBJECTS`, `EVENT_LABELS` and the payload type, and keeps `matchTriggers` and `EMITTABLE_EVENTS`. `packages/workflows` adds `@comp/core` as a `workspace:*` dependency.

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
- `CompEventType` in `packages/workflows/src/sdk.ts` comes from the catalog, and `sdk.test.ts` checks that they are equal. `emitRefusal` reads an `emitters` field from the catalog instead of its hard-coded map.

**Phase 1 events**

| Event | Subject | Payload | Emitted by | Listeners |
|---|---|---|---|---|
| `framework.adopted` | framework | `{ key }` | `Compliance.adoptFramework`, `Structure.createFramework` | `control-state`, `score-history`, `trust-claims` |
| `framework.archived` | framework | `{ key }` | `Compliance.archiveFramework` | `control-state`, `trust-claims` |
| `framework.reordered` | framework | `{ key }` | `Compliance.order`, for each framework that moved | `trust-claims` |
| `framework.changed` (internal, ADR 0067) | framework | `{ key, change: details \| requirements \| links }` | `Structure` writes to a framework's details, requirements or links | `control-state`, `score-history`, `trust-claims` |
| `control.updated` | control | `{ change: status \| owner \| notes \| definition \| evidence }` | `Controls.update`; `Structure` writes to a control's definition (`definition`) or its evidence items (`evidence`) | `control-state`, `tasks` |
| `control.state_changed` | control | `{ from, to }` | `control-state` (listener) | `risks`, `trust-claims`; workflows |
| `evidence_proof.added` | evidence_proof | `{ evidenceId, originKind }` | `Evidence.addProof`, `EvidenceWriter` | `control-state`, `tasks` |
| `evidence_proof.revoked` | evidence_proof | `{ evidenceId, originKind }` | `Evidence.revokeProof`, `EvidenceWriter` | `control-state` |
| `evidence.due` | evidence | `{ kind: due_soon \| expired }` | clock | `control-state`, `tasks` |
| `control_signal.changed` | control_signal | `{ sourceKind, outcome, severity }` | `SignalWriter` | `evidence`, `control-state`, `tasks`, `risks` |
| `control_signal.overdue` | control_signal | `{ severity }` | clock | `control-state`, `tasks`, `risks` |
| `task.created` | task | `{ producer, priority }` | `Tasks.create`, `TaskWriter` | workflows |
| `task.completed` | task | `{ producer }` | `Tasks.update`, `TaskWriter` | workflows |
| `person.added` | person | `{ source }` | `People.create`, `people-directory` | `signals`, `tasks` |
| `person.updated` | person | `{ status }` | `People.update` | `signals`, `tasks` |
| `person_check.decided` | person_check | `{ kind, status }` | `People.recordCheck`, `Policies.acknowledge` | `signals`, `tasks` |
| `person_check.expired` | person_check | `{ kind }` | clock | `signals`, `tasks` |
| `policy.created` | policy | `{}` | `Policies.create` | workflows |
| `policy.published` | policy | `{ versionId }` | `Policies.publish` | `signals`, `trust-claims`, `tasks` |
| `policy.declined` | policy | `{ versionId }` | `Policies.decline` | `tasks` |
| `policy.updated` | policy | `{ change: restored \| name \| description \| owner \| approver \| review \| controls }` | `Policies.update` | `trust-claims`; workflows |
| `policy.archived` | policy | `{}` | `Policies.archive` | `signals`, `trust-claims` |
| `policy.review_due` | policy | `{ kind: due_soon \| overdue }` | clock | `signals`, `tasks` |
| `vendor.created`, `vendor.updated`, `vendor.archived` | vendor | `{ change? }` | `Vendors.*` | `signals`, `tasks`, `trust-claims`, `policy-drift` (phase 3) |
| `vendor.review_due` | vendor | `{ kind }` | clock | `signals`, `tasks` |
| `risk.created`, `risk.updated`, `risk.closed` | risk | `{ sourceKind }` | `Risks.*`, `RiskWriter` | `signals`, `tasks` (`risk.closed` only); workflows |
| `risk.accepted` | risk_acceptance | `{ riskId }` | `Risks.accept` | `signals`, `control-state`, `tasks` |
| `risk_acceptance.expiring` | risk_acceptance | `{ riskId }` | clock (14 days before) | `tasks` |
| `risk_acceptance.expired` | risk_acceptance | `{ riskId }` | clock | `signals`, `control-state`, `tasks` |
| `member.joined` | user | `{}` | `Auth.ts` hook (`recordNow`) | `people-directory`; workflows |
| `workspace.day_closed` | workspace | `{ day }` | clock | `score-history` |

**Module events** (with their module's phase)

| Event | Subject | Payload | Emitted by | Listeners |
|---|---|---|---|---|
| `vendor.connected` | vendor | `{ connectionId, integration }` | `Connections.complete` | `policy-drift`, `tasks`; workflows |
| `vendor.disconnected` | vendor | `{ connectionId, integration }` | `Connections.disconnect` | `policy-drift`, `tasks`; workflows |
| `vendor.connection_lost` | vendor | `{ connectionId, integration, code }` | `scan` job, gateway (a failed refresh or assume) | `tasks`; workflows |
| `vendor_scan.completed` | vendor_scan | `{ coverage: full \| partial }` | `scan` job import | `signals` (refresh every finding of the connection) |
| `vendor_finding.found` | vendor_finding | `{ severity }` | `scan` job import | `control-link`, `signals` |
| `vendor_finding.reopened` | vendor_finding | `{ severity }` | `scan` job import | `signals` |
| `vendor_finding.fix_verified` | vendor_finding | `{ severity }` | `scan` job import (absence confirmed) | `signals` |
| `vendor_finding.status_changed` | vendor_finding | `{ status }` | `Vendors.setFindingStatus` | `signals` |
| `pentest.finished` | pentest_run | `{ outcome }` | pentest runner | `signals` |
| `pentest_finding.found` | pentest_finding | `{ severity }` | pentest runner | `control-link`, `signals` |
| `pentest_finding.resolved` | pentest_finding | `{ by: retest \| rerun }` | pentest runner | `signals` |
| `pentest_finding.reopened` | pentest_finding | `{ severity }` | pentest runner | `signals` |
| `pentest_finding.status_changed` | pentest_finding | `{ status }` | `Pentests.setFindingStatus` | `signals` |
| `vendor_document.added` | vendor_document | `{ kind }` | `Vendors.uploadDocument` | `vendor-reports` |
| `vendor_document.analyzed` | vendor_document | `{ opinion, exceptions: none \| some }` | `vendor-reports` | `control-link`, `signals`, `risks`, `tasks` |
| `vendor_document.expiring`, `vendor_document.expired` | vendor_document | `{ kind }` | clock (30 days before; on the date) | `signals`, `tasks` |
| `vendor_requirement.decided` | vendor_requirement | `{ status }` | `Vendors.decideRequirement` | `signals`, `tasks` |
| `control_link.changed` | the source | `{ sourceKind }` | `Controls.updateLinks` (member edits, 9.1) | `signals` |
| `policy.drift_detected` | policy | `{ fact }` | `policy-drift` | `tasks`, `policy-draft`; workflows |
| `policy.drift_resolved` | policy | `{ fact }` | `policy-drift` | `tasks` |
| `device.checked` | device | `{ compliant: yes \| no }` | device check-in | `signals`, `tasks` |
| `device.removed` | device | `{}` | `Devices.remove` | `signals`, `tasks` |
| `device.stale` | device | `{}` | clock (7 days without a check-in) | `signals`, `tasks` |
| `trust_center.claim_lost` | trust_claim | `{ frameworkId }` | `trust-claims` | workflows |

Customer events (shown in the workflow trigger picker): `framework.adopted`, `framework.archived`, `control.state_changed`, `task.*`, `person.*`, `policy.*`, `vendor.*`, `vendor_document.analyzed`, `vendor_document.expired`, `risk.*`, `member.joined`, `vendor_scan.completed`, `vendor_finding.*`, `pentest*`, `device.*`, `trust_center.claim_lost`. The others are internal.

**Loop guard.** An event that a listener emits has `depth = parent depth + 1` and `cause_event_id`. API writes and the clock emit at depth 0. `ctx.emit` refuses an event with `depth > 10`. A refusal drops that one event and logs the chain of `cause_event_id`s at warning level. It does not fail the delivery, and the rest of `apply` commits. The daily reconcile repairs what the dropped event would have changed. A workflow run started by an event still emits nothing (ADR 0038).

The longest chain without a repeated event type has 7 events (depth 0 to 6):

```
vendor_document.added (0, API) → vendor-reports → vendor_document.analyzed (1)
  → risks → risk.created (2) → signals (risk_register) → control_signal.changed (3)
  → evidence → evidence_proof.added (4) → control-state → control.state_changed (5)
  → risks → risk.updated (6), or → trust-claims → trust_center.claim_lost (6)
```

A real chain can pass through one event type again for another subject. For example, a new risk changes the risk register signal on `RSK-09`, and that control then changes state. Such chains end because every writer emits only on a real change (8.4). The cap of 10 leaves room for them and stops a true loop. A test walks `LISTENERS` × `EVENTS` through each listener's `emits` and checks that no chain without a repeated event type reaches the cap (section 14).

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
  /** Every event type that apply or its writers can emit. The loop test reads it (8.2). */
  readonly emits: readonly EventType[];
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
  /** Records an event in this transaction with depth + 1. Drops and logs it past depth 10 (8.2).
   *  Throws a `bug` ListenerError for a type that is not in `emits`. */
  readonly emit: (event: HubEventInput) => Promise<void>;
  readonly writers: HubWriters;     // signals, evidence, controlState, tasks, risks, trust, score
}
```

Rules:

- A listener reads current rows by id. It never trusts that a payload is still true.
- `apply` must give the same result when it runs twice for the same events. Writers upsert on natural keys (8.6).
- A listener never writes a table that another listener's writer owns. It calls that writer.
- **Row locks.** Deliveries for other subjects run in parallel, so a writer locks the rows it recomputes before it reads anything. `ControlStateWriter.recompute` runs `SELECT … FROM control WHERE id = ANY($1) ORDER BY id FOR UPDATE` first. It takes `from` from the locked row, and it emits `control.state_changed` only when the new state differs (dedupe key `state:<controlId>:<stateChangedAt>`). `TaskWriter` and `RiskWriter` lock the row of their natural key the same way (`ORDER BY id FOR UPDATE`, after an insert of a missing row with `ON CONFLICT DO NOTHING`). `SignalWriter.refresh` takes `pg_advisory_xact_lock` on `<workspaceId>:<sourceKind>:<sourceId>` before it reads the source. The fixed order prevents deadlocks.
- **`agent_off`.** A listener that needs the agent fails with `agent_off` when the agent is off. This code does not count as an attempt (8.7).
- `HubEvent` is `{ id, type, workspaceId, subjectId, actorUserId, occurredAt, payload, depth }`, with the payload decoded by the catalog Schema. An undecodable row fails the delivery with `invalid`.
- Listeners live in `apps/api/src/services/hub/listeners/<id>.ts`. `listeners/index.ts` exports `LISTENERS` as an array; a test checks unique ids, kebab case, and catalog event names.

### 8.4 Listeners

Each listener is the built-in step of one system workflow, `check:<id>`, named in the last column (section 10). Its triggers are the listener's events.

| Listener | Events | Subject key | Does | System workflow |
|---|---|---|---|---|
| `people-directory` | `member.joined` | event subject | Upserts a `person` by email with `user_id` and `source = member`. Emits `person.added` for a new row. | Add members to People |
| `control-link` | the `links.linkOn` events of every adapter with `links.by = "jev"` (from `ADAPTERS`) | event subject | `prepare`: asks Jev to link the source to SCF controls with the adapter's `linkText` (9.1). `apply`: writes `source_control_link` rows through `LinkWriter`, then calls `SignalWriter.refresh(source)`. | Link findings to controls |
| `signals` | every event that an adapter lists, plus `control_link.changed` | event subject | Calls `adapter.sourcesOf(event, tx)`, then `SignalWriter.refresh` for each source. The writer locks the source, upserts the rows and sets `void` on rows that the adapter no longer returns. It emits `control_signal.changed` for each row whose outcome or `source_version` changed. | Collect control signals |
| `evidence` | `control_signal.changed` | event subject | `pass` with proof: `EvidenceWriter.prove` on the items that the signal names (below), origin key `signal:<signalId>:<sourceVersion>`. A new `source_version` revokes the proof of the old one. `fail` or `void`: revokes that signal's proofs. `accepted`: no proof change. It has `reconcile` and `daily: true`. | Keep evidence up to date |
| `control-state` | `evidence_proof.*`, `evidence.due`, `control_signal.changed`, `control_signal.overdue`, `risk.accepted`, `risk_acceptance.expired`, `control.updated`, `framework.adopted`, `framework.archived` | event subject | `ControlStateWriter.recompute(controlIds)` under row locks (8.3): the columns of 7.0. Emits `control.state_changed` when `state` changes. | Keep control state current |
| `tasks` | the events of the core rules, plus the events of every adapter's `tasks` rules (8.4.1) | event subject | `TaskWriter.ensure` or `TaskWriter.close` per rule (8.4.1). | Open and close compliance tasks |
| `risks` | `control_signal.changed`, `control_signal.overdue`, `control.state_changed`, `vendor_document.analyzed` | event subject | `RiskWriter`: a high or critical fail past fix-by gets a risk (`source_kind` from the signal, `treatment = undecided`, owner = control owner, controls linked, SCF risk = the control's first `likely` risk by weight). Report exceptions give a vendor risk. | Raise risks from failing controls |
| `vendor-reports` | `vendor_document.added` | event subject | `prepare`: reads the file and extracts fields through the AI Gateway (9.3). `apply`: writes the document fields and `vendor_requirement` rows; emits `vendor_document.analyzed`. | Read vendor security reports |
| `policy-drift` | `vendor.connected`, `vendor.disconnected`, `vendor.created`, `vendor.updated`, `vendor.archived`, `policy.published`, `policy.archived` | workspace id | No `prepare`, no agent. `apply` compares observed tools with `policy.facts` (9.4) and with the stored drifts (`policy_drift`). It emits `policy.drift_detected` for a new drift and `policy.drift_resolved` when an open drift matches again or its policy no longer names the fact. | Spot policy drift |
| `policy-draft` | `policy.drift_detected` | event subject | `prepare`: starts the draft session (9.4). It fails with `agent_off` while the agent is off. `apply`: no rows. | Draft policy updates for drift |
| `trust-claims` | `control.state_changed`, `framework.*`, `policy.published`, `policy.updated`, `policy.archived`, `vendor.*` | workspace id | `TrustWriter`: claims per framework and control. Emits `trust_center.claim_lost` for a lost claim (phase 4). | Keep trust center claims current |
| `score-history` | `workspace.day_closed`, `framework.adopted` | workspace id | `ScoreWriter`: one `framework_score_day` row per active framework. | Record daily framework scores |

**Evidence items of a proof.** The `evidence` listener proves only the items that the signal names:

1. the signal's `evidenceCodes` (8.10), for each code that is an applicable item of the control;
2. else the `evidence_code` of its source link (Jev adapters, 9.1);
3. else the control's `ATT-<scf id>` item, when the control has one.

When no step gives an item, the signal still counts in control state, but it writes no proof. The listener logs `no_evidence_item`. It never proves every item of a control, because one source rarely proves unrelated items. For example, an acknowledgement signal on `HRS-08.2` must not prove the training items `E-SAT-02` and `E-SAT-04`. Paused items get no signal proof (7.0).

Every `apply` recomputes from current rows under the locks of 8.3, so the order across subject keys does not change the result. A listener resolves the rows it affects (for example, every control linked to an evidence item) inside `apply`.

Workflow triggers are not a listener. Dispatch inserts their runs in the claim transaction, so an event with no listener and no trigger writes no delivery row.

#### 8.4.1 Task rules

| Rule | Lives in | Opens when | Assignee | Due | Closes when | `subject_ref` |
|---|---|---|---|---|---|---|
| Fail signal | `tasks` | `control_signal.changed` to `fail` with severity critical, high or medium, for any source kind except `workforce`, `device` and `vendor_requirement` | owner of the linked in-scope control with the highest weight; else the source's owner; else the workspace owner | `fix_by` | `control_signal.changed` to `pass`, `accepted` or `void` | `signal:<source_kind>:<source_id>` |
| Evidence due | `tasks` | `evidence.due`, for an applicable item that is not paused | evidence owner; else the owner of its first control | `valid_until` | `evidence_proof.added` that makes the item `current` (7.0) | `evidence:<id>` |
| Acceptance expiry | `tasks` | `risk_acceptance.expiring` | risk owner | `expires_at` | `risk.accepted` (a new acceptance) or `risk.closed` | `risk_acceptance:<riskId>` |
| Owner change | `tasks` | `control.updated { change: owner }` | moves open hub tasks of that control to the new owner | — | — | — |
| Policy review | `policy` adapter | `policy.review_due` | policy owner | `next_review_at` | `policy.published` with a new review date | `policy_review:<policyId>` |
| Policy drift | `policy` adapter | `policy.drift_detected` | policy owner | 30 days | `policy.drift_resolved`, or `policy.published` or `policy.declined` of the drift draft | `policy_drift:<policyId>:<fact>` |
| Vendor review or report | `vendor` adapter | `vendor.review_due`, `vendor_document.expiring`, `vendor_document.expired` | vendor owner | due or expiry date | `vendor.updated` with a new review date, or `vendor_document.analyzed` that gives an acceptable current report (9.3) | `vendor_report:<vendorId>` |
| Reconnect | `vendor` adapter (phase 2) | `vendor.connection_lost` | the member of a personal connection (`connection.user_id`); else the vendor owner; else the workspace owner | 7 days | `vendor.connected` for that connection, or `vendor.disconnected` | `connection:<connectionId>` |
| Customer requirement | `vendor_requirement` adapter (phase 2) | `vendor_document.analyzed` with open requirements | owner of the linked control | 30 days | `vendor_requirement.decided` to `met` or `not_applicable` | `vendor_requirement:<id>` |
| Person check | `workforce` adapter | `person.added`, `person.updated` or `person_check.expired` leaves a person in scope without a counting check of a kind (7.0, 9.5) | the person's manager; else the workspace owner | 30 days after start | `person_check.decided` gives a counting check, or the person leaves the scope | `person_check:<personId>:<kind>` |
| Device check | `device` adapter (phase 4) | `device.checked` with a check that does not pass, or `device.stale` | the person's member account; else their manager | 14 days | `device.checked` that passes, or `device.removed` | `device:<deviceId>:<checkKind>` |
| Device return | `device` adapter (phase 4) | `person.updated` to `leaving` or `left`, for each active device | the person's manager; else the workspace owner | `left_at` | `device.removed` | `device_return:<deviceId>` |

Each rule has its own `subject_ref` prefix, so two rules never share a task. The Fail signal rule leaves out `workforce`, `device` and `vendor_requirement` signals, because their own rules open one task per person, device or requirement. Without this, one fail would give a second task for the control owner.

Priority comes from severity: critical → urgent, high → high, medium → normal, other → low. SLA days, from comp-neo's pentest `SLA_DAYS`: critical 7, high 30, medium 90, low and info none.

### 8.5 The job queue

Queue `hub`, prefix `comp:bull`, on Bun's `RedisClient` through `createBunRedisClient`. The connection helper moves to `apps/api/src/services/bullmq-connection.ts`, and `workflow-bullmq.ts` and `memory-copy-bullmq.ts` import it. Global concurrency `HUB_CONCURRENCY` (default 16) through `setGlobalConcurrency`. BullMQ `attempts` is 1 on every job, with `removeOnComplete` and `removeOnFail`. The worker decodes job data with `Schema`. It logs and drops data that it cannot read.

| Job | Added by | Job id or dedupe | Does |
|---|---|---|---|
| `dispatch` | `Hub.wake()` after a commit; a minute scheduler | `deduplication: { id: "dispatch", keepLastIfActive: true }` | 8.1 |
| `deliver` | dispatch after its commit (delay 1 s); `repair`; a retry (delay to `next_attempt_at`) | `deduplication: { id: "deliver:<listener>:<workspace>:<subject>", keepLastIfActive: true }` | 8.1 |
| `repair` | minute scheduler | scheduler | Adds `deliver` jobs for pending rows that are due and rows whose lease ended. Adds `reconcile` jobs for workspaces whose `hub_listener_state.version` is lower than the listener's, 50 a minute. Prunes (8.7). |
| `clock` | 5-minute scheduler | scheduler | 8.9 |
| `reconcile` | `repair`; a daily scheduler at 03:00 UTC for `daily` listeners; the CLI; `Hub.resumed` | `jobId: "reconcile.<listener>.<workspace>.<version, day or resume.<epoch ms>>"` | Runs `listener.reconcile` in one transaction, then sets `hub_listener_state`. `repair` and the daily pass skip a paused check. |
| `provision` | `Hub.provision` (a new workspace, from `Auth.ts`); `provisionAll` at startup | `jobId: "provision.<workspaceId>"` | Makes the system workflows of 10 in one workspace and moves them to newer preset versions (ADR 0057). Moved from the `workflows` queue, so checks exist without the agent. |

`Hub` is an Effect layer in `apps/api/src/services/hub/Hub.ts`. It opens the queue and the worker with `Effect.acquireRelease`, as `Memory.ts` and `WorkflowEngine.ts` do, and it starts whether or not `AGENT_PROXY_SECRET` is set.

**Every core check is a system workflow with a built-in step that runs as a direct job** (ADR 0057). The work runs in `apps/api` without the agent, except the drift draft. Each delivery or scan is also a run of the check's system workflow (section 10). The internal jobs make events, start due work or mend leases, and are not workflows:

| Core check | System workflow | Built-in step runs as | Queue |
|---|---|---|---|
| Signals, evidence, control state, tasks, risks, trust claims, score history | `check:<listener>` (8.4) | `deliver` of each listener | `hub` |
| People checks | `check:signals` (the `workforce` adapter, 9.5) and `check:people-directory` | `deliver` | `hub` |
| Vendor report reads | `check:vendor-reports` (9.3) | `deliver` | `hub` |
| Policy drift detection | `check:policy-drift`; the draft is `check:policy-draft` and waits for the agent (9.4) | `deliver` | `hub` |
| Finding links | `check:control-link` (9.1) | `deliver` | `hub` |
| Scheduled and on-demand vendor scans | `check:vendor-scans`, one run per scan (9.1.5) | `scan` | `scans` |
| Times that pass | internal | `clock` (8.9) | `hub` |
| Rebuilds and provisioning | internal | `repair`, `reconcile`, `daily`, `provision` (8.8) | `hub` |
| Due scans and lost scans | internal | `scan-tick` | `scans` |
| Pentests and retests | none: a member starts each one; results reach `check:signals` and `check:control-link` as events | `pentest-tick`, `run` (9.2) | `pentests` |
| Memory copies | none | `memory-copy`, as now | `memory-copy` |

### 8.6 Idempotency keys

| Level | Key |
|---|---|
| Event (producer retries) | `workflow_event (workspace_id, dedupe_key)`: `scan:<scanId>:finding:<findingId>:<kind>`, `scan:<scanId>:completed`, `lost:<connectionId>:<updatedAt>`, `adopt:<frameworkId>:<adoptedAt>`, `state:<controlId>:<stateChangedAt>`, `drift:<policyId>:<fact>:<observedHash>:<detection>`, `drift_resolved:<policyId>:<fact>:<detection>` |
| Clock events | Each key holds the event kind and the time value, so a repeated window emits nothing new: `overdue:<signalId>:<fixBy>`, `due:<evidenceId>:<kind>:<validUntil>`, `check:<personCheckId>:<validUntil>`, `review:<policyId>:<kind>:<nextReviewAt>`, `vendor_review:<vendorId>:<reviewDueAt>`, `report:<documentId>:<kind>:<validUntil>`, `acceptance:<id>:<kind>:<expiresAt>`, `stale:<deviceId>:<lastCheckInAt>`, `day:<workspaceId>:<YYYY-MM-DD>`. A revoke emits `risk_acceptance.expired` with the same key as the clock, so the clock adds nothing later. |
| Fan-out | `hub_delivery (event_id, listener)`; `workflow_run (event_id, trigger_id)` |
| BullMQ | the dedupe ids in 8.5; `jobId: "scan.<scanId>"` on the `scans` queue and `jobId: "pentest.<runId>"` on the `pentests` queue. BullMQ refuses a custom job id with a colon unless it has exactly three colon-separated parts, so custom ids join their parts with dots. |
| Scan | `vendor_scan (connection_id)` where the scan is active: one active scan per connection |
| Finding | `vendor_finding (workspace_id, fingerprint)` |
| Signal | `control_signal (workspace_id, source_kind, source_id, scf_control_id)` |
| Source link | `source_control_link (workspace_id, source_kind, source_id, scf_control_id)` |
| Proof | `evidence_proof (evidence_id, origin_key)` |
| Task | `task (workspace_id, producer, subject_ref)` |
| Risk | `risk (workspace_id, source_kind, source_id)` for hub risks |
| Agent session | eve `operationId`: `drift:<policyId>:<fact>:<observedHash>:<detection>`, `report:<documentId>:<sha256>` |
| Jev link cache | Redis `comp:jev:link:<releaseId>:<sourceKind>:<checkKey>`, 30 days, no workspace in the key (ADR 0028) |

### 8.7 Order, retries and dead letters

- **Order.** Per listener and subject key, in `created_at` order of the deliveries. A subject in backoff blocks only its own later deliveries. Nothing is ordered across subjects or listeners.
- **Retries.** On a `ListenerError` or a defect, the deliveries go back to `pending` with `next_attempt_at = now + min(30 s × 2^(attempts − 1), 1 h)` and the error code. After 8 attempts they are `failed`.
- **Agent off.** `agent_off` is the one exception. It does not count as an attempt. The deliveries go back to `pending` with `next_attempt_at = now + 10 min`, without limit, until the agent is on. Prune keeps their events, because they are still pending.
- **Leases.** A running delivery holds a 5-minute lease. `repair` returns rows with an ended lease to `pending`.
- **Dead letters.** Failed rows stay 30 days. `bun run hub:redrive --listener <id> [--workspace <id>] [--since <date>]` (in `apps/api/scripts`) sets them to `pending` with `attempts = 0`. A listener that the registry no longer lists has its rows failed with `unknown_listener`.
- **Pause.** A paused check's deliveries wait as `paused`, never failed, and count no attempt (section 10). Resume sets them `pending`, due now.
- **Prune.** Done rows go after 7 days, with the succeeded runs of `driver = 'hub'`. Events go 7 days after `processed_at` when no delivery for them is pending, running or paused (`pruneEvents` adds that check).
- **Logs.** Each failure logs listener, workspace, event id, code and the first 300 characters.

### 8.8 Replay and backfill

The hub does not replay old events: they are pruned after 7 days. It rebuilds state from current rows instead.

- **New listener.** Version 1 has no `hub_listener_state` row in any workspace, so `repair` queues `reconcile` for every workspace. This is the backfill.
- **Changed rules.** Raise `version`. Every workspace reconciles again.
- **Daily.** Listeners with `daily: true` (`signals`, `evidence`, `control-state`, `tasks`) reconcile once a day. The daily pass repairs gaps from a clock that was down or a delivery that failed.
- **Manual.** `bun run hub:reconcile --listener <id> [--workspace <id>]`.
- **Signals.** `signals.reconcile` calls every adapter's `sources(tx, workspaceId)`, refreshes each source, and sets `void` on rows whose source is gone.
- **Evidence.** `evidence.reconcile` reads every signal with outcome `pass` and proof. It writes the proof of the current `source_version` on the items of 8.4 when that proof is missing. It revokes signal proofs whose signal is no longer `pass` or whose `source_version` is old.

### 8.9 The clock

Every 5 minutes, `clock` reads each time column through a partial index, for rows whose time fell in the last hour. It records the events with the dedupe keys of 8.6, so a repeated window emits nothing new. The daily reconcile repairs a longer gap.

The core rows below live in the clock. A module's rows come from its adapter's `clock` field (8.10), so the clock needs no change for a new module. A test checks that every event with the emitter "clock" has a dedupe key pattern in 8.6.

| Column | Event | Lives in |
|---|---|---|
| `control_signal.fix_by` (outcome `fail`) | `control_signal.overdue` | clock |
| `evidence.valid_until` minus the window (7.0) | `evidence.due { kind: due_soon }` | clock |
| `evidence.valid_until` | `evidence.due { kind: expired }` | clock |
| `person_check.valid_until` | `person_check.expired` | `workforce` adapter |
| `policy.next_review_at` minus 14 days, and the date | `policy.review_due { kind: due_soon \| overdue }` | `policy` adapter |
| `vendor.review_due_at` | `vendor.review_due` | `vendor` adapter |
| `vendor_document.valid_until` minus 30 days, and the date | `vendor_document.expiring`, `vendor_document.expired` | `vendor` adapter |
| `risk_acceptance.expires_at` minus 14 days, and the date | `risk_acceptance.expiring`, `risk_acceptance.expired` | clock |
| `device.last_check_in_at` plus 7 days | `device.stale` | `device` adapter (phase 4) |
| 00:05 UTC each day, per workspace with an active framework | `workspace.day_closed` | clock |

Scan due times are not clock events. The `scan-tick` job reads `connection.next_scan_at` and starts the scans itself (9.1.5).

### 8.10 How a module, scanner or framework connects

**A module** (pentests, devices, a background check provider) touches these places:

1. Its tables in `contract.prisma`, with prefixes.
2. Its write service emits catalog events through `RecordTx.event` in the same transaction.
3. Its events in `@comp/core/events`. `EVENTS` is a typed record, so a missing subject, label or payload fails type checks.
4. One adapter in `packages/compliance/src/adapters/<module>.ts`, registered in `ADAPTERS: { [K in SourceKind]: SignalAdapter<K> }`. `SourceKind` lists only the kinds whose module has landed, and a module adds its kind with its adapter. The compiler then forces the entry. The adapter holds the module's signal rules, task rules, clock columns and link text.
5. A module that must read a file or call a model before it has signals adds one listener for that step. Vendor reports do this (`vendor-reports`).

```ts
export interface SignalAdapter<K extends SourceKind> {
  readonly kind: K;
  readonly events: readonly EventType[];
  /** The sources that an event changes. A device check-in changes one source per check kind. */
  readonly sourcesOf: (event: HubEvent, tx: DbTx) => Promise<readonly string[]>;
  /** How the source reaches controls:
   *  rule: a fixed control list; jev: rows of source_control_link (9.1);
   *  source: the source row names its controls (policy_control). */
  readonly links:
    | { readonly by: "rule"; readonly controls: readonly ScfControlId[] }
    | {
        readonly by: "jev";
        /** The events that add a source that needs links, such as vendor_finding.found. */
        readonly linkOn: readonly EventType[];
        readonly fallback: ScfControlId | null;
        readonly linkText: (state: SourceState<K>) => string;
      }
    | { readonly by: "source" };
  /** Every source of a workspace, for reconcile. */
  readonly sources: (tx: DbTx, workspaceId: string) => Promise<readonly string[]>;
  /** Pure from here: the current source row(s) to signal drafts. */
  readonly read: (tx: DbTx, workspaceId: string, sourceId: string) => Promise<SourceState<K> | null>;
  readonly signals: (state: SourceState<K>, now: Date) => readonly SignalDraft[];
  /** The module's task rules (8.4.1). The tasks listener adds their events to its own. */
  readonly tasks?: readonly TaskRule[];
  /** The module's time columns (8.9). The clock reads them through partial indexes. */
  readonly clock?: readonly { readonly table: string; readonly column: string; readonly event: EventType; readonly offsetsDays: readonly number[] }[];
}

export interface SignalDraft {
  readonly scfControlId?: ScfControlId;      // rule and source adapters; Jev adapters get their links from source_control_link
  readonly outcome: "pass" | "fail" | "accepted" | "void";
  readonly severity: Severity | null;
  readonly fixBy: Date | null;
  readonly riskAcceptanceId: string | null;
  /** The ERL items that this signal proves (8.4). Empty: the link's evidence_code, else the ATT item. */
  readonly evidenceCodes?: readonly string[];
  readonly proof: { readonly summary: string; readonly details: JsonObject; readonly validUntil: Date | null } | null;
  readonly sourceVersion: string;
}
```

Nothing else changes. `signals`, `evidence`, `control-state`, `tasks`, `risks`, `trust-claims`, `control-link` and the clock derive their events, task rules, clock columns and link text from `ADAPTERS`. A test checks that the `tasks` listener's events equal its core events plus the events of every adapter's task rules.

**A scan provider** is one catalog entry with a `scan` capability (9.1.1). Its findings are `vendor_finding` rows, so it uses the `vendor_finding` adapter and adds no adapter, event or table.

**A scanner with its own tables** (pentests) is a module whose findings are free text. It uses `links: { by: "jev", linkOn, fallback, linkText }`. `linkText` returns the candidate text, such as the check title, check id, service, resource kind and CWE. `control-link` reads its events from the adapter, so the scanner does not change `control-link`. Vendor findings are the template.

**A framework** is one `FRAMEWORKS` entry (6.5). Signals, proofs and tasks key on a control's code, which is its SCF id for a catalog control, so a framework adopted today shows the effect of signals that exist already. Nothing is replayed.

**A custom framework or control** (ADR 0067) needs no code change. The agent makes it through the `Structure` service. A custom control's code never has the shape of an SCF id, so no rule adapter targets it, and vendor-finding and customer-requirement links accept only SCF controls and catalog evidence items. It passes through its status, its proofs and its policy and risk links. A structure edit emits `framework.changed` or `control.updated` (8.2), and `control-state`, `trust-claims` and `score-history` react as they do to `framework.adopted`.

## 9. Module integrations

This repo has none of these modules today. comp-neo has cloud scans, pentests, vendor documents, people, devices and the trust center. Each port keeps comp-neo's module code and adds the events and the adapter below. The hub and its tests land first, with fixture sources.

### 9.1 Vendor integrations and scans (the reference case)

Every vendor is one kind of record. A vendor connects through an **integration**: an entry of the `@comp/integrations` catalog (`packages/integrations`). A connection is the same for every integration. Its capabilities come from the entry: `tools` now, `scan` for cloud entries, and more later. There is no cloud security module, page, record kind, source kind or event family.

**What is wrong in comp-neo, and the fix:**

| Gap (comp-neo) | Fix |
|---|---|
| Three connection stores (`McpConnection`, `VendorConnection`, `CloudEnvironment`) and a separate cloud module with its own pages | One catalog entry with capabilities, and one `connection` row per vendor account |
| Evidence matches 11 regexes on `checkId service` and ignores `CloudIssueControl` | Signals use the Jev link rows. No text rules. |
| No control owner task | `tasks` opens one task per failing critical, high or medium finding for the owner of the linked control |
| One generic monthly "scan pass" proof per code | One fix proof per finding when a full scan verifies the fix, with the finding, check, resource, dates and scan |
| High or critical `wont_fix` blocks until a scan proves absence, and needs no acceptance | `wont_fix` on high or critical needs a risk acceptance with an expiry; outcome `accepted` stops the block until it expires |
| Suppressed (not applicable) issues still block | Suppressed findings are `void` |
| Jev picks from 8 candidates that a fixed `SERVICE_DOMAINS` map chooses | Candidates come from all SCF controls; links key on SCF ids, so later frameworks need no new link |

#### 9.1.1 The catalog entry

`packages/integrations/src/catalog.ts` (`@comp/integrations`). The catalog stays client-safe: it holds no secret, and the API config holds every client id and secret.

```ts
export interface Integration {
  readonly id: string;            // also the default connection key and tool prefix
  readonly name: string;
  readonly domain: string;        // the vendor match (9.1.2), the logo and the integrations.sh entry
  readonly summary: string;
  readonly description: string;
  /** workspace: one account of the company, made by owners and admins (AWS, Google Workspace).
   *  personal: one member's own account, seen only by that member (Granola, Superhuman). */
  readonly audience: "workspace" | "personal";
  readonly connect: ConnectMethod;
  readonly capabilities: readonly Capability[];
}

export type ConnectMethod =
  | { readonly kind: "mcp-oauth"; readonly mcpUrl: string }        // today's discovered MCP OAuth
  | { readonly kind: "oauth"; readonly client: OAuthClientKey; readonly authorizeUrl: string;
      readonly tokenUrl: string; readonly scopes: readonly string[] }   // client id and secret from API config
  | { readonly kind: "aws-role" }                                   // a role ARN and an external id that the API makes
  | { readonly kind: "api-key"; readonly fields: readonly { key: string; label: string; secret: boolean }[] };

export type Capability =
  | { readonly kind: "tools"; readonly source: "mcp" }                           // proxied through the gateway
  | { readonly kind: "tools"; readonly source: "native"; readonly module: NativeToolModule }  // API LocalTools
  | { readonly kind: "scan"; readonly scanner: "prowler"; readonly provider: ScanProvider;
      readonly defaultIntervalMinutes: number };                                 // 1440 for every provider

export type ScanProvider = "aws" | "gcp" | "azure" | "github" | "m365" | "googleworkspace";
```

- `vendor` (the "by <vendor>" string) goes. The vendor record is the vendor.
- An `mcp-oauth` entry has no scopes and no tool list, as now (ADR 0013). An `oauth` entry names its scopes on purpose.
- `offersMcpOAuth` stays the check for custom MCP connectors. A custom connector is an `mcp-oauth` entry with `tools`. The owner or admin who adds it picks its audience.
- Slack (`apps/api/src/http/slack.ts`) becomes a `workspace` entry: `oauth` with client `slack`, and `tools`. An owner or admin installs it once for each Slack team. `account_key` is the team id, and the credentials hold the bot token. Workflow steps post through this connection.
- A member's Slack user is not a connection. Each member links their own Slack user once with **Link Slack** in Personal settings → Connections. The Slack sign-in returns `team.id` and `authed_user.id`, and the API writes a `slack_member` row (5.2). The chat channel finds the member through that row and uses the bot token of the team's connection.
- The fake ids `@native/slack` and `google-mail` go. Google Mail stays a personal mailbox on the sign-in account (ADR 0041). It is not a vendor connection.
- Today's MCP entries (Granola, Superhuman and the others) get `audience: "personal"`, `connect: mcp-oauth` and `tools` from MCP.
- Phase 2 adds two entries. `aws`: `workspace`, `aws-role`, `scan` with provider `aws`. `google-workspace`: `workspace`, `oauth` with client `google-admin` and admin read scopes, and native `tools` (users, 2-step verification state, admin roles). Later entries add GitHub, Okta and the other scan providers.

#### 9.1.2 The vendor link

- `vendor.integration` names the entry of a vendor. `Vendors.create` fills it when the vendor's domain equals a catalog `domain` or the domain of a workspace custom connector. A member can change it on the vendor sheet.
- A vendor with `integration = null` has no Connect. T3 Code is an example. It is still a full vendor: reports, risks, requirements, review dates and signals work as for any vendor.
- Connect on a vendor of a `personal` entry needs the vendor row. Connect in Personal settings → Connections (`POST /api/connections`) adds the vendor (`status = in_review`) when the workspace has none.

#### 9.1.3 Connections

`connection` (5.2) is the existing table with new columns. A connection belongs to the workspace and to one vendor. `user_id` is set only for a personal connection. Keep the `cnx_` id.

| Action | Workspace entry | Personal entry |
|---|---|---|
| Connect, reconnect, disconnect | owners and admins | the member, for their own connection |
| Change access, scan interval, pause | owners and admins | the member (access only) |
| Scan now | any member | — |
| See status | any member | the member |
| Add or remove a custom connector | owners and admins | owners and admins |

**Connect methods** (`Connections.start` and `Connections.complete`):

- `mcp-oauth`: today's flow (`oauth.ts`), unchanged.
- `oauth`: the API sends the browser to `authorizeUrl` with the entry's scopes. `state` is single-use and lives 10 minutes in KV, as now.
- `aws-role`: `start` makes an external id from 32 random bytes (base64url). A person never chooses it. The API keeps it sealed in KV for 1 hour and returns a CloudFormation quick-create link and a CloudShell script. The role `CompAI-VendorAccess-<sha256(externalId)[0:32]>` trusts the API's AWS principal with `sts:ExternalId`, with `MaxSessionDuration` 3600. It has `SecurityAudit`, `ViewOnlyAccess` and the Prowler 5.44.0 additions policy. The member pastes the role ARN. Before it saves, `complete` assumes the role with the external id and calls `GetCallerIdentity`. It also tries a random external id, which must fail, and it refuses the platform's own accounts. `account_key` is the AWS account id.
- `api-key`: `complete` makes one read call with the values before it saves.

After a save, the status is `active` and `Connections.complete` emits `vendor.connected`. For an entry with `scan`, it sets `scan_interval_minutes` to the entry default and starts the first scan (`trigger = connect`).

**Failures.** A failed token refresh, role assume or upstream sign-in sets `status = needs_reconnect` and `last_error`, and emits `vendor.connection_lost` (dedupe `lost:<connectionId>:<updatedAt>`). Tools and scans of that connection stop until a reconnect. The Reconnect task rule (8.4.1) opens a task for the member of a personal connection, or else for the vendor owner. This replaces `ReconnectRequired` for vendor connections.

**Disconnect** deletes the connection row and its credentials and emits `vendor.disconnected`. Findings stay with `connection_id = null`. A new connection to the same `account_key` takes them again by fingerprint.

**Credentials.**

- `credentials` holds sealed JSON, a tagged union on the connect method: `mcp-oauth` and `oauth` (client, tokens, discovery), `aws-role` (`roleArn`, `externalId`) and `api-key` (the values).
- The API seals them with AES-256-GCM. The key comes through HKDF from `BETTER_AUTH_SECRET` with the purpose `connection-credential`, and the associated data is `connection:<workspaceId>:<connectionId>`. This is a port of comp-neo's `CredentialStore` (`packages/cloud-scans/src/credential-store.ts`).
- Only API code opens them: `gatewayConnections` and `scanSession`. They never go into a shape, a job, a log, a tool result, the agent or a step token. Pending values in KV are sealed and expire.
- The migration of phase 2 re-seals today's rows. Slack's team id moves to `account_key`, and each member's Slack user moves to `slack_member`. No plaintext prefix stays in `credentials`.

**Migration of today's rows** (phase 2):

- Each row gets the vendor of its integration. The migration finds the workspace vendor whose domain equals the catalog `domain` or the custom connector's domain. When there is none, it adds one with `status = in_review`.
- Granola, Superhuman and the other MCP rows stay personal rows of their member.
- The Slack rows of one workspace and one team become one workspace connection with the newest bot token. Each Slack row also gives one `slack_member` row.

#### 9.1.4 Tools for the agent and workflows

- **Gateway.** `gatewayConnections(principal)` returns the workspace's active connections with a `tools` capability, plus the caller's own personal connections. The gateway checks membership on every request, as now.
- **Tool names.** The prefix is `connection.key`, not the integration id: `<key>__<tool>`. The key is the integration id, or `<integration>-<n>` for a second account. The agent sees `connections__<key>__<tool>`.
- **Native tools** are `LocalTool`s that the API builds from the connection's credentials, as `calendarTool` does. Google Workspace user and admin role reads have `readOnlyHint: true`.
- **Access.** `connection.access` caps every user of the connection. The chat permission modes still ask before writes (ADR 0019, 0033).
- **Workflows.** A grant is `{ kind: "app", connectionId: "cnx_…", access }` with the real connection id. The editor lists the workspace connections with tools (`gatewayAppTools`, keyed by connection id). `step-tool` opens that connection, not a connection of the publisher. Personal connections are not grantable. A step with a write grant needs an owner or admin to publish. Previews stub every tool without `readOnlyHint: true`, as now. The phase 2 migration maps each stored slug to the workspace connection of that integration.
- **Example.** "When a person becomes `leaving`, post their Google Workspace admin roles in #it." The trigger is `person.updated`. The steps use the `google-workspace` connection with a read grant and the `slack` connection with a write grant.
- **Cache.** `tools/list` reads Redis `comp:connection:tools:<connectionId>` (10 minutes). `step-tool` looks up one connection, not every app. A reconnect or an access change deletes the key.

#### 9.1.5 Scans

A scan is not a tool of the upstream. It is a Comp AI write: Prowler runs against the account, and the API imports the result.

- **Interval.** `connection.scan_interval_minutes`: default 1440 (`defaultIntervalMinutes`), and a check of 60 to 43,200. The sheet offers 1 h, 6 h, 12 h, 24 h and 7 d. `next_scan_at = max(now, last_scan_at + interval)`. A `paused` connection gets no scheduled scan.
- **On demand.** `POST /api/connections/:id/scan` and `comp__scan_vendor` insert a `vendor_scan` (`trigger = manual`) and add a `scan` job. During an active scan, they return the active scan.
- **Queue.** `scans`, prefix `comp:bull`, on the shared `bullmq-connection.ts`. Concurrency `SCAN_CONCURRENCY` (default 4). BullMQ `attempts` is 1. The `Scans` layer opens it with `Effect.acquireRelease` and starts without `AGENT_PROXY_SECRET`.

| Job | Added by | Job id | Does |
|---|---|---|---|
| `scan-tick` | 5-minute scheduler | scheduler | Reads active connections with `next_scan_at <= now` through the partial index, 50 per page. Inserts a `vendor_scan` (`trigger = schedule`) for each and adds `scan`. Fails scans whose lease ended. |
| `scan` | `scan-tick`, Scan now, connect | `scan.<scanId>` | The steps below |

**Steps of a `scan` job:**

1. Set the scan `running` with a lease. `Connections.scanSession(connectionId)` checks that the connection is `active` and has `scan`.
2. Get short-lived credentials. For `aws-role`, assume the role with the API's own AWS principal and the external id, for 3600 s, with a read-only session policy and the session name `comp-vendor-scan`. Check again that the external id is required, and refuse platform accounts. For `oauth` and `api-key` providers, use a token that was just refreshed, or the key, for this job only.
3. Run Prowler through `ScanRunner` (below). The job data holds only `{ scanId }`. Credentials go only into the environment of the sandbox command: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN`. Nothing goes to disk, a log or the job.
4. Set the scan `importing`. Import the result in one transaction (9.1.6). Set `coverage`, the counts, `finished_at`, `connection.last_scan_at` and `next_scan_at`. Emit `vendor_scan.completed`.
5. On a credential failure, set the connection to `needs_reconnect` (9.1.3). On another failure, set the scan `failed` with a fixed code. Every failed scan, also one whose lease ended, sets `next_scan_at` to now plus the interval. The next scan starts at the normal interval.

**Where Prowler runs.** Prowler must reach the provider's API hosts. The eve sandboxes cannot run it: they start from `deny-all` and reach only the API host (ADR 0038, `apps/agent/agents/workflows/agent/sandbox.ts`). So `ScanRunner` is a separate service in `apps/api`:

- **Production.** One Vercel Sandbox per scan (`@vercel/sandbox` `Sandbox.create({ networkPolicy, persistent: false, timeout })`), with 2 vCPUs and a timeout of 60 minutes. It starts from a snapshot base: `prowler==5.44.0` in a root-owned venv on Python 3.13. The snapshot name is a hash of the Prowler version, the runtime, the region and the setup steps.
- **Network policy.** Only the snapshot build reaches PyPI (`pypi.org`, `files.pythonhosted.org`), and it has no credential. A scan sandbox starts from the snapshot. During the scan, it reaches only the provider's hosts. For AWS, these are the exact service and region hosts of the reviewed operation manifest, with no wildcard. After the scan, the sandbox reaches no host. The worker reads the output files out of the sandbox. The sandbox never reaches the Comp AI API.
- **Limits.** Prowler runs in parallel check groups. It never runs the checks that read secrets (`EXCLUDED_CHECKS`). Output stops at 20,000 findings. The credentials last 1 hour, with a 5-minute reserve.
- **Tests and dev.** Tests inject a fixture runner that returns stored Prowler output. Without sandbox credentials, the `scan` job fails with `scanner_unavailable`, and the sheet shows the error.

#### 9.1.6 Findings and their signals

**Import** (port of comp-neo's `scan-import.ts`):

- The fingerprint is `sha256(provider|account|region or "global"|check id|resource id)`. `resource_id` falls back to the resource uid, then the name, then `check:account:region`.
- A new fingerprint inserts an `open` finding and emits `vendor_finding.found`. An `info` finding imports with `suppressed = true`.
- A finding that a person or a fix closed (`resolved`, `false_positive`, or `wont_fix`, with `resolved_by` not `not_found`) is closed for good. A scan updates only its `last_seen_at`.
- A finding that a scan closed (`resolved_by = not_found`) and that a scan finds again reopens. The import emits `vendor_finding.reopened`.
- **Fix verification.** Only a scan with `coverage = full` resolves missing findings. It sets `verified_absent`, `verified_at` and `verified_scan_id` only when two conditions are true. First, the finding's `last_seen_at` is before the start of this scan. Second, this scan saw an explicit PASS for the same check, account, region and resource. Then it emits `vendor_finding.fix_verified`. A partial scan never verifies.
- Event dedupe keys are `scan:<scanId>:finding:<findingId>:<kind>` (8.6).

**Links.** `control-link` handles `vendor_finding.found` (the adapter's `linkOn`):

1. Build candidates. Rank SCF controls by word overlap between the check title and check id and each control's name and description, as comp-neo's `rankCandidates` does. Add the service and the resource kind as extra words. Rank all 1,591 controls, and keep the top 8. The ranking only picks candidates. Jev decides the link.
2. Ask Jev once per check key `<provider>:<check_id>`, with the 8 candidates and the ERL items of each candidate. Jev may pick up to 3 controls, each at confidence 0.6 or more (comp-neo's `LINK_FROM`). For each control, Jev also picks the one ERL item that a fix proves, or none. Cache the answer in Redis without a workspace (8.6).
3. `LinkWriter` writes `source_control_link` rows (`linked_by = jev`, with `evidence_code`). With no link, or when Jev fails, it links the fallback `VPM-06` ("Vulnerability Remediation Process", weight 10) with `linked_by = rule` and `evidence_code = E-VPM-09` ("Flaw Remediation Actions"). An open critical finding always counts against a real control.
4. A member can add or remove links on the finding, and change the evidence item, through `PATCH /api/control-links` (`Controls.updateLinks`). The service calls `LinkWriter` (`linked_by = member`) and emits `control_link.changed`, and `signals` refreshes the source. A member link wins over Jev. A removed link keeps its row with `removed_at`, so Jev never adds it again.

**Adapter.** The vendor module has three adapters in `adapters/vendor.ts`: `vendor` (9.3), `vendor_requirement` (9.3) and `vendor_finding`. A finding's signals are signals of its vendor, and the findings tab shows them (4.7). `vendor_finding` uses `links: { by: "jev", linkOn: ["vendor_finding.found"], fallback: "VPM-06", linkText }`, and `signals(finding, now)`:

| Finding state | Outcome | Severity | Fix-by | Proof |
|---|---|---|---|---|
| `suppressed` or `false_positive` | `void` | — | — | — |
| open, in progress, or resolved by a person but not `verified_absent` | `fail` | finding severity | `first_found_at` + SLA | — |
| `verified_absent` after a fail | `pass` | — | — | fix proof |
| `wont_fix`, medium or low | `accepted` | finding severity | — | — |
| `wont_fix`, high or critical, acceptance active | `accepted` | finding severity | — | — |
| `wont_fix`, high or critical, acceptance expired or revoked | `fail` | finding severity | the expiry + 7 days | — |

The rule "a person's close is not proof" from comp-neo (`cloud-evidence.ts`) stays: only a scan sets `verified_absent`.

**Fix proof.** `sourceVersion = "verified:<verified_at>"`, so a fix that a later scan undoes and a new fix give two proofs. Summary: "AWS check s3_bucket_public_access_block failed on arn:aws:s3:::invoices from 2 Nov 2026. A full scan on 20 Nov 2026 confirms the fix." Details: `{ findingId, checkId, resourceId, firstFoundAt, fixAppliedAt, verifiedAt, scanId, before: "FAIL", after: "PASS" }`. `validUntil` = `verified_at` plus the control's cadence. The proof goes to the link's `evidence_code` (8.4). When the finding reopens, the outcome becomes `fail`, and `evidence` revokes the proof with the reason "Found again by scan <id>".

**`wont_fix`.** `comp__set_vendor_finding_status({ finding_id, status: "wont_fix", acceptance })` and `PATCH /api/vendor-findings/:id`:

- High or critical without `acceptance` fails with `AcceptanceRequired`. Only owners and admins can send `acceptance`.
- One `transactWithTxid` does five things:
  1. `RiskWriter.ensureForSource` finds or creates the `risk` with `source_kind = vendor_finding` and `source_id` (5.6).
  2. The same call links the finding's controls (`risk_control`, `source = hub`).
  3. Insert `risk_acceptance`, with `expires_at` at most 365 days ahead.
  4. Set the finding status and `risk_id`.
  5. Emit `vendor_finding.status_changed` and `risk.accepted`.
- `signals` sets `accepted` with `risk_acceptance_id`. `control-state` drops the block and sets `accepted_until`. `tasks` closes the fix task.
- 14 days before expiry, `tasks` opens "Renew or fix: <check> on <resource>" for the risk owner. At expiry the outcome goes back to `fail`, and the fix task opens again.
- The acceptance itself is proof of exception management. The `risk_acceptance` rule adapter writes a `pass` signal on `GOV-04.2` ("Exception Management") with the acceptance as proof (9.9).

**Scans.** `vendor_scan.completed` makes `signals` refresh every finding of the connection.

#### 9.1.7 What is ported from comp-neo

| comp-neo | Port |
|---|---|
| `packages/vendor/src/aws-template.ts`, `aws-role-script.ts` | The CloudFormation template and the CloudShell script, with the API's principal and the role name of 9.1.3 |
| `packages/cloud-scans/src/aws-roles.ts`, the external id check in `packages/contracts/src/workspace/cloud-scanning.ts` | Role assume, the check that the external id is required, the refusal of platform accounts, session names |
| `packages/security/src/cloud-scan/runner-scripts.ts`, `scan-targets.ts` | The Prowler 5.44.0 pin, the setup, the command, `EXCLUDED_CHECKS`, the output caps and `PROVIDER_HOSTS` |
| `packages/cloud-scans/src/full-sandboxes.ts`, `packages/security/src/cloud-scan/aws-full-profile.ts` | Sandbox creation, the network policy per step, and the exact AWS host list (`awsFullNetwork`) |
| `packages/cloud-scans/src/credential-store.ts` | Credential sealing with associated data |
| `packages/security/src/cloud-scan/findings.ts`, `apps/trigger/src/cloud-scans/scan-import.ts` | The fingerprint, the import, closed for good, reopen, `resolveMissing` and the `verifiedAbsent` rule |
| `apps/trigger/src/cloud-scans/classification.ts` | The Jev question and the 0.6 link threshold, in `control-link` |
| `packages/vendor-scans/src/registry.ts` | The time limits per scan |

Not ported: the Trigger.dev tasks (the `scans` queue replaces them), `CloudEnvironment` and its standalone pages, the `VendorScanBinding`, `VendorScanCapability`, `VendorScanTarget`, `VendorScanCycle` and `VendorScanAttempt` tables, `SERVICE_DOMAINS` as a link rule, the 11 evidence regexes, and the separate MCP and vendor catalogs. The Azure and Microsoft 365 PowerShell base comes with those providers, later.

### 9.2 Pentests and retests

| Source | Links | Signals |
|---|---|---|
| `pentest_run` (a finished report) | rule: `VPM-18` ("Penetration Testing"), `TDA-17.4` ("Application Penetration Testing") | `pass` with the report as proof, valid 365 days, on `E-VPM-02` ("Penetration Testing - Application"). The test took place; its findings are separate signals. |
| `pentest_finding` | Jev, from title, CWE, endpoint and remediation; fallback `VPM-06` | open → `fail` with SLA; `resolved` by a retest or rerun → `pass` with fix proof (`retest:<runId>`); `accepted` → needs a risk acceptance, as a vendor finding `wont_fix` does; reopened → `fail`, and the fix proof is revoked |

- comp-neo's pentest module emits nothing on resolve or reopen (`apps/trigger/src/pentests/store.ts`). The port emits `pentest_finding.resolved` and `pentest_finding.reopened` there.
- comp-neo's finding tasks have no assignee (`delivery.ts`). Here `tasks` assigns the control owner.
- A run that sees a known finding again records no finding event; it may rate it anew. `pentest.finished` refreshes the signals of every finding the run saw (`run_pentest_findings`, `last_run_id`), so a new severity changes its signal, fix-by and task.
- Only a finished run is imported: `run.json` says `completed`, or, without a `run.json` status, Strix exited with 0 (Strix exits with 2 both for a finished run that found something and for a failure). A run that stopped before it finished fails with `output_invalid`, whatever it wrote: its list holds only the findings it reached, and importing it would resolve the rest.

| Job | Added by | Job id | Does |
|---|---|---|---|
| `pentest-tick` | 5-minute scheduler | scheduler | Fails running or reporting runs whose lease ended (`lease_expired`). Queues `run` again for runs still `queued` after 10 minutes, whose job was lost. It reads no findings and starts no test. |
| `run` | Start, Retest, `pentest-tick` | `pentest.<runId>` | Claims the run under a lease, runs Strix through `PentestRunner`, stores the report and imports the result in one transaction. |
- A retest run (`trigger = retest`, `retest_of_finding_id`) that resolves the finding writes fix proof that names both runs.

### 9.3 Vendor security reports

1. A member uploads a report (vendor sheet, Documents) or the agent attaches one. `Vendors.uploadDocument` stores the file (section 12) and emits `vendor_document.added`.
2. `vendor-reports.prepare` reads the file. It asks the model for a structured result through the AI Gateway (`AI_GATEWAY_API_KEY`), and an Effect `Schema` checks the result. The result holds the kind, the audit period, the opinion, the exceptions (text and affected criteria) and the carve-outs. It also holds the certificate expiry, the scope, `scopeCoversService` (`yes | no | unknown`) and the list of customer requirements (CUECs). The listener calls no agent and needs no `AGENT_PROXY_SECRET`.
3. `apply` writes `period_start`, `period_end`, `valid_until`, `opinion`, `exception_count` and `extracted`, and one `vendor_requirement` per CUEC. A value that a member typed stays, as `factOutcome` rules do (ADR 0025). The event `vendor_document.analyzed` follows.
4. `control-link` links each CUEC to an SCF control with Jev, as `source_control_link` rows (`linkOn: vendor_document.analyzed`). It has no fallback. An unlinked CUEC asks a member for a link.
5. Signals, through two adapters:
   - `vendor` (rule: `TPM-15` "Review of Third-Party Services" with `E-TPM-03`, and `TPM-10` "Third-Party Risk Assessments & Approvals" with `E-TPM-02`). An **acceptable current report** depends on its kind:

     | Kind | Acceptable when |
     |---|---|
     | `soc2_type2`, `soc2_type1` | `valid_until > now` and `opinion = unqualified` |
     | `iso27001` | `valid_until > now` (the certificate expiry) and `scopeCoversService = yes`. A member can set `scopeCoversService` on the document. |
     | `pentest_letter`, `dpa`, `other` | never alone |

     The outcome is the first row that matches:

     | Vendor state | Outcome | Proof |
     |---|---|---|
     | `archived` | `void` | — |
     | `in_review` | `fail` (medium, no fix-by) | — |
     | `review_due_at` passed | `fail` (medium, no fix-by) | — |
     | critical or high, with an acceptable current report | `pass` | the report, its kind and its period; valid until the earlier of its `valid_until` and `review_due_at` |
     | critical or high, without an acceptable current report (none, expired, a qualified or adverse opinion, an ISO scope that does not cover the service, or letters only) | `fail` (medium, no fix-by) | — |
     | medium or low | `pass` | the approval and the review date; valid until `review_due_at` |

   - `vendor_requirement` (Jev link, no fallback): `open` → `fail` (medium, no fix-by, so it never blocks); `met` → `pass` with the member's decision as proof; `not_applicable` → `void`. The proof goes to the link's `evidence_code`.
6. `risks` creates a vendor risk for a report with exceptions (`source_kind = vendor_document`), linked to `TPM-18` ("Third-Party Deficiency Remediation").
7. The clock emits `vendor_document.expiring` 30 days before `valid_until`. `tasks` opens "Request a new SOC 2 report from <vendor>" for the vendor owner.

### 9.4 Policy drift

- **Facts.** `packages/compliance/src/policy-facts.ts` defines `PolicyFacts`: `identity_provider`, `device_management`, `cloud_provider`, `code_host`, `ticketing`, each a tool key or `none`. A fact is a policy value, not a vendor type: the vendor has no type field. A policy stores the facts that its text uses (`policy.facts`). The `draft-policy` skill writes them with each draft.
- **Observed tools.** `observedTools(tx, workspaceId)` reads three sources:
  - active vendors by `vendor.integration`. `TOOL_OF_INTEGRATION` in `policy-facts.ts` maps a catalog id to a fact and a tool key, such as `okta` → `identity_provider: okta` and `google-workspace` → `identity_provider: google-workspace`;
  - active workspace connections by integration id (`@comp/integrations` catalog);
  - the members' sign-in provider (better-auth `account.provider_id`) for addresses on the workspace website's domain.
- **Drift.** Check each fact of each published policy. Drift is true when the observed set for that fact does not hold the policy's value. The example: Okta is archived as a vendor and Google Workspace is added. `identity_provider` was `okta` and is now only `google-workspace`.
- **Detection.** `policy-drift` has no `prepare` and calls no agent. It checks after every vendor change and when a policy is published or archived. Each drift's state is a `policy_drift` row (one per policy and fact), which only this listener writes: the outbox is pruned after 7 days, so its dedupe keys never decide. Its `apply` emits `policy.drift_detected { fact }` when a fact starts to drift, or drifts from another set of tools (dedupe `drift:<policyId>:<fact>:<observedHash>:<detection>`, where `<detection>` counts the fact's detections, so the same drift coming back after a resolution is detected again). An open drift with the same tools emits nothing, also after its draft was declined. It emits `policy.drift_resolved { fact }` (dedupe `drift_resolved:<policyId>:<fact>:<detection>`) when the observed tools match the fact again, or when the policy is no longer published or no longer names the fact. `tasks` opens a task for the policy owner.
- **Draft.** A separate listener, `policy-draft`, handles `policy.drift_detected`. Its `prepare` starts a `comp` session with the `draft-policy-edit` skill in Auto mode, through `AgentSessions.start` (`apps/api/src/services/workflow-sessions.ts`), with the operation id from 8.6. The session calls `comp__draft_policy_version` with `source = drift` and `drift_fact`.
- **Approval.** The draft never publishes itself. The approver publishes or declines it on the policy sheet. `Policies.decline` emits `policy.declined`, and `tasks` closes the drift task.
- **Agent off.** The drift task opens, because detection needs no agent. `policy-draft` fails with `agent_off`, which does not count as an attempt (8.7). It starts the session when the agent is on.

### 9.5 People checks

The `workforce` rule adapter has one source per check kind (`source_kind = workforce`, `source_id = <kind>`), so one signal per workspace, kind and control. `sourcesOf` returns every kind for `person.added` and `person.updated`, and the check's kind for `person_check.decided` and `person_check.expired`. The ERL column is each signal's `evidenceCodes` (8.10):

| Check kind | SCF control (2026.3) | ERL items it proves |
|---|---|---|
| `background_check` | `HRS-05` Personnel Screening | `E-HRS-17` |
| `policy_acknowledgement` | `HRS-08.2` Policy Familiarization & Acknowledgement | `E-HRS-18` |
| `policy_acknowledgement` | `HRS-06.1` Rules of Behavior | `E-HRS-22` |
| `security_awareness` | `SAT-04` Security, Compliance & Resilience Awareness Training | `E-SAT-02`, `E-SAT-04` |
| `departure` | `HRS-12` Personnel Termination | `E-HRS-19` |
| `departure` | `IAC-04.2` Termination of Employment | `E-HRS-19` |

- **Scope.** People with status `joining` or `active`. For `departure`, the people who left in the last 90 days.
- **Outcome.** `pass` when every person in scope has a counting check of the kind (7.0). Otherwise `fail` (medium, no fix-by). With nobody in scope, the outcome is `void`.
- **Proof.** Counts and person ids, valid until the earliest check expiry or the control cadence.
- **Tasks.** The adapter's Person check rule opens one task per person who lacks a counting check (8.4.1). So the to-do list names people, not a percentage. The Fail signal rule does not apply to `workforce` signals.
- **Sources of checks.** Members record checks (`comp__record_person_check`, the person sheet), and a member's **Acknowledge** on a policy writes `policy_acknowledgement`. Provider integrations come later as modules with their own events.

### 9.6 Device checks (phase 4)

- **Port.** comp-neo's device agent checks, run inside the Comp AI desktop app's main process (`apps/desktop/src/device-checks/`, ADR 0056). There is no separate agent app. A check-in route writes `device` (`dev`) and emits `device.checked`. comp-neo emits no device events today; its check-in only refreshes the UI (`apps/api/src/modules/devices/devices.service.ts`).
- **When.** Every packaged build, and dev builds unless started with `COMP_DEVICE_CHECKS=0`. Only while a member is signed in to a workspace in the app. Once shortly after launch or sign-in, then every `DEVICE_CHECK_IN_SECONDS`.
- **Enrolment.** Automatic. When the computer has no token for the signed-in member and workspace, main makes a PKCE verifier and sends the window only its challenge. The window asks `POST /api/devices/enrolments` with its session and hands the code back. Main trades code and verifier at `POST /api/device-agent/enrolments` for a `da1_` token, kept per member and workspace with Electron's `safeStorage`. A sign-out or a workspace switch stops the old pair's checks. A 401 drops the token and enrols again.
- **Install.** In a browser, the person sheet's Devices tab offers the desktop download link: Comp AI for desktop, this app with device checks. Inside the desktop app it shows this computer's state instead (ADR 0056).
- **Rule links.** `disk_encryption` → `CRY-07.1` Encrypting Storage Media and `MDM-04`; `screen_lock` → `CFG-04.3` Session Lock; `firewall` → `END-07` Software Firewall; `antivirus` → `END-04` Malicious Code Protection; `os_up_to_date` → `VPM-08` Software & Firmware Patching; `password_policy` → `IAC-15` Password-Based Authentication.
- **Fleet signal.** One `device` source per workspace and check kind. `sourcesOf` returns every check kind of the device for `device.checked`, `device.removed` and `device.stale`. The outcome is `pass` when every active device of an active person passed the check at its newest check-in within 7 days. Otherwise it is `fail` (medium, no fix-by). Proof: device counts and the newest check-in time.
- **Tasks.** The adapter's Device check rule opens one task per device and check kind that does not pass (a fail, or a result the API could not verify or the agent did not report, which fail the fleet signal too), for the person's member account or their manager (8.4.1). The Fail signal rule does not apply to `device` signals.
- **Departure.** When a person leaves, the adapter's Device return rule opens "Collect or wipe <device>" for each active device. `device.removed` closes it.
- **Clock.** The adapter's `clock` field adds `device.last_check_in_at` plus 7 days → `device.stale` (8.9). A device that never checked in counts from `device.created_at`.
- **Where devices show.** Only on the person sheet's Devices tab (4.5): there is no `/people?view=devices`. A device row opens the device sheet stacked over the person's, and a ⌘K device result opens the person's sheet on Devices with the device's sheet over it (`?sheet=person:<id>:devices,device:<id>`), so closing the device returns to its person.

### 9.7 Trust center (phase 4)

- **Claims.** `trust-claims` keeps one `trust_claim` per active framework and in-scope control. A claim is eligible when the control `state` is `passing` and the framework is active, the rule of comp-neo's `eligibility.ts` on our state column.
- **Content.** Subprocessors are vendors with `is_subprocessor` that are not archived. Policies are the published ones. The listener reads them at publish time. It marks the published site stale on `vendor.*` and `policy.*`, so content does not wait for a manual republish (a comp-neo gap).
- **Events.** A claim that a published site shows and that becomes ineligible emits `trust_center.claim_lost`, which a workflow can send to Slack.
- **No database triggers.** comp-neo stamps `refreshRequestedAt` with about 11 triggers and a 5-minute sweep. Here the hub's events do it.

### 9.8 Policy adapter (phase 1)

- **Source.** One `policy` source per policy (`source_kind = policy`, `source_id = <policyId>`). Events: `policy.created`, `policy.published`, `policy.archived`, `policy.review_due`.
- **Links.** `links: { by: "source" }`. The controls come from `policy_control`, and each draft has `linked_by = member`. A policy with no `policy_control` row has no signals.
- **Outcome**, per linked control (first row that matches):

  | Policy state | Outcome | Proof |
  |---|---|---|
  | `archived` | `void` | — |
  | no published version | `fail` (medium, no fix-by) | — |
  | published, and `next_review_at` passed | `fail` (medium, no fix-by) | — |
  | published, review not due | `pass` | the published version: revision, approver and `published_at`; valid until `next_review_at` |

- **Evidence.** `evidenceCodes` is the `policy_control.evidence_code` of that control, such as `E-GOV-01.16` "Identification & Authentication Policy". When it is empty, the proof goes to the control's `ATT-<scf id>` item, if one exists (8.4).
- **`source_version`.** `published:<versionId>:<nextReviewAt>`. A new version or a new review date writes a new proof.
- **Task rules.** Policy review and Policy drift (8.4.1). **Clock.** `policy.next_review_at` minus 14 days, and the date (8.9).

### 9.9 Risk register and risk acceptance adapters (phase 1)

**`risk_register`.** One source per workspace (`source_kind = risk_register`, `source_id = <workspaceId>`). Events: `risk.created`, `risk.updated`, `risk.closed`, `risk.accepted`, `risk_acceptance.expired`.

| SCF control (rule link) | ERL item it proves |
|---|---|
| `RSK-09` Risk Identification | `E-RSK-04` |
| `RSK-11` Risk Owner | `E-RSK-03` |
| `RSK-17` Risk Remediation | `E-RSK-03` |

- `void` when the workspace has no open risk.
- `pass` when every open risk has an owner, a treatment other than `undecided`, and a `review_due_at` that has not passed.
- `fail` (medium, no fix-by) otherwise, so the register never blocks a control. The proof summary names the risks that miss a field.
- Proof: open risks by treatment and the earliest `review_due_at`. It is valid until that date, or 90 days when no risk has a review date.
- `source_version`: a hash of the open risk ids, their treatments and their review dates.

**`risk_acceptance`.** One source per acceptance (`source_kind = risk_acceptance`, `source_id = <acceptanceId>`). Events: `risk.accepted`, `risk_acceptance.expired`. Rule link: `GOV-04.2` "Exception Management", which proves `E-GOV-06`.

- `pass` while the acceptance is not revoked and `expires_at` is later than now. The proof is the acceptance: the risk, the person who accepted it, the note and the expiry. It is valid until `expires_at`.
- `void` when the acceptance is revoked or expired. The `evidence` listener then revokes its proof.

The `vendor_finding` and pentest adapters read the same acceptance through `risk_acceptance_id` on their own signals (9.1, 9.2).

## 10. Workflows

Every core check is a system workflow (ADR 0057, which supersedes the empty preset list of ADR 0054). Its first step is a locked built-in step that the API runs with the hub's guarantees (8.1, 8.7). Owners and admins can add steps after it and pause it. Members also write their own workflows with the workflow agent.

### 10.1 System checks

| Check id | Preset key | Name | Built-in action | Starts on |
|---|---|---|---|---|
| `people-directory` | `check:people-directory` | Add members to People | `hub:people-directory` | the listener's events (8.4) |
| `control-link` | `check:control-link` | Link findings to controls | `hub:control-link` | the listener's events |
| `signals` | `check:signals` | Collect control signals | `hub:signals` | the listener's events |
| `evidence` | `check:evidence` | Keep evidence up to date | `hub:evidence` | the listener's events |
| `control-state` | `check:control-state` | Keep control state current | `hub:control-state` | the listener's events |
| `tasks` | `check:tasks` | Open and close compliance tasks | `hub:tasks` | the listener's events |
| `risks` | `check:risks` | Raise risks from failing controls | `hub:risks` | the listener's events |
| `vendor-reports` | `check:vendor-reports` | Read vendor security reports | `hub:vendor-reports` | the listener's events |
| `policy-drift` | `check:policy-drift` | Spot policy drift | `hub:policy-drift` | the listener's events |
| `policy-draft` | `check:policy-draft` | Draft policy updates for drift | `hub:policy-draft` | the listener's events |
| `trust-claims` | `check:trust-claims` | Keep trust center claims current | `hub:trust-claims` | the listener's events |
| `score-history` | `check:score-history` | Record daily framework scores | `hub:score-history` | the listener's events |
| `vendor-scans` | `check:vendor-scans` | Scan connected vendors | `scans:scan` | each connection's scan interval (`scan-tick`, 9.1.5) |

- **Not workflows.** The clock, `repair`, `reconcile`, `daily`, `dispatch`, `provision`, `scan-tick` and `pentest-tick` only make events, start due work or mend leases. Pentests have no schedule (a member starts each test and retest), so they have no system workflow; their results are events, which show as runs of `check:signals` and `check:control-link`.
- **Where they live.** `packages/workflows/src/checks.ts` (client-safe) holds `CHECKS: Record<CheckId, { name, description, pauseWarning, revision }>`, `checkPresetKey(id)`, `checkIdOf(presetKey)`, `BUILTIN_STEP_KEY = "check"`, `CheckSummary`, `ScanSummary` and `TallyKey`. `apps/api/src/services/hub/check-presets.ts` builds `CHECK_PRESETS` from `CHECKS` and `LISTENER_SPECS` (`{ id, version, events }` per listener, exported by `hub/listeners/index.ts` without deps). `apps/api/src/services/system-presets.ts` exports `SYSTEM_PRESETS = CHECK_PRESETS` and `presetByKey`. `@comp/workflows/presets` keeps the plan functions and `RETIRED_PRESETS`.
- **Versions.** A hub check's preset version is `listener.version + CHECKS[id].revision`; the scan check's is its revision. Raise `revision` for a change to the name, description or warning. `check-presets.test.ts` keeps each preset's version and trigger list in a fixture, checks that `CHECKS` has one entry per listener plus `vendor-scans`, and that every action names a registered listener or `scans:scan`.
- **The definition.** One node and one edge, `trigger → check`:

```ts
{
  key: "check", kind: "builtin", name: CHECKS[id].name, label: "Built in",
  inputs: [], outputs: [{ name: "summary", description: "What the check wrote" }],
  tools: [], code: null, agent: null, each: null,
  builtin: { action: "hub:<listener id>" },          // or "scans:scan"
}
```

  Triggers: one enabled event trigger per event of the listener (`signals` has 35, `tasks` 31; the schema allows `MAX_CHECK_TRIGGERS = 64`, and `definitionProblems` keeps `MAX_TRIGGERS = 20` for a definition without a built-in step). The scan check has no triggers. `manual` is null. `concurrency` is 5 and limits only the added steps.
- **Schema rules** (`definitionProblems`): `kind = "builtin"` exactly when `builtin` is set; a built-in step has no code, agent settings, `each`, tools or inputs; at most one per definition; its only incoming edge is from `trigger`, and no other step has an edge from `trigger`. A definition with a built-in step has a start and needs no code in that step. `builtin` is `Schema.optionalKey`, so stored versions decode.

### 10.2 Runs

Each hub delivery is one run, and each scan is one run. Runs are small: no code, input or log is in a shape (ADR 0042), and the summary is in the built-in step's `output`, which only the one-run shape syncs.

- **Columns.** `workflow_run.driver` (`engine`, `hub` or `scans`; default `engine`) says who moves the run. `hub_delivery.run_id` links a delivery to its run. The engine's store reads only `driver = 'engine'` (`claimRun`, `liveRuns`, `idleWaits`, `stalledSteps`, `expiredLeases`); a test checks each query.
- **Hub runs.** `planCheckRun(event, check, newId)` in `workflow-plan.ts`, called in the dispatch claim (8.1). It uses the check's trigger row for the event type (ON CONFLICT `(event_id, trigger_id)`), `trigger_type = 'event'`, `input = eventPayload(event)`, the event's subject, `acts_as = version.published_by ?? event.actor_user_id`, and one step row per node. `planEvent` skips definitions with a built-in step, and the listening-trigger query leaves out `check:` workflows.

| Hub moment | `hub_delivery` | run (driver `hub`) | built-in step |
|---|---|---|---|
| dispatch claim | `pending` (`paused` while paused) | `queued` | `pending` |
| deliver claim | `running`, attempts + 1 | `running`; `started_at` on the first claim | `running`, `attempt` |
| apply commits | `done` | no added steps: `succeeded`; added steps: `queued`, driver `engine`, then a `run` job | `succeeded`, `output` = `CheckSummary` |
| failure with attempts left | `pending`, backoff | `waiting`, `error` = code and message | `waiting`, `resume_at` = next attempt |
| `agent_off` | `pending`, no attempt | `waiting`, "Waits for the agent" | `waiting` |
| behind a failed row | `pending` | `queued`, "Waits for an earlier delivery" | `pending` |
| 8 attempts, `invalid`, `unknown_listener` | `failed` | `failed` | `failed` |

- **Summary.** `CheckSummary = { batch, written, emitted }`. `ApplyCtx` gets `tally(key: TallyKey, n)`, and `hubWriters(tx, tally)` counts each row it changes. `TallyKey`: `people`, `links`, `signals`, `proofs_added`, `proofs_revoked`, `control_states`, `tasks_opened`, `tasks_closed`, `risks`, `claims`, `scores`, `documents`, `drifts`, `sessions`. A batch of n deliveries writes the batch's summary to each of its n runs, with `batch: n`. The run detail says "Applied with n − 1 other events".
- **Scan runs.** `Scans.start` inserts the run in the transaction that inserts the `vendor_scan` row: driver `scans`, `trigger_type` `schedule` from `scan-tick` or `manual` (with `started_by`) for Scan now and a new connection, `request_key = scan:<scanId>`. The import finishes it with `ScanSummary = { scanId, vendorId, connectionId, coverage, found, reopened, fixed }`. A failed scan fails the run with the scan's error code. Added steps are handed to the engine as for hub runs.
- **Added steps.** They run in the engine (agent on), take the workflow's slots, and act as the version's publisher (ADR 0038). They read `inputs.summary` and `inputs.event`. With the engine off they wait `queued`, and the reaper queues them when it starts. Hub runs never count toward `consecutive_failures`. While a check is suspended, the hub ends each run after the built-in step, with the added steps `skipped` and `skipped_reason = 'suspended'`.
- **Previews and manual runs.** A preview stubs the built-in step as "would do" and runs the added steps. A manual run of a check answers `not_runnable`.
- **Retention.** Succeeded hub runs go with their done deliveries after 7 days (8.7); other runs after 30 days.

### 10.3 Pause and resume

- **Where.** `workflow.status = 'paused'` on the check's workflow. No other flag.
- **Pause** (owner or admin). In one transaction: the workflow becomes `paused`, and that workspace's `pending` deliveries of the listener become `paused` (index `hub_delivery_paused` on `(workspace_id, listener) WHERE status = 'paused'`). Dispatch inserts `paused` rows while it is paused, and `claimDeliveries` re-checks under the key's lock (8.1). Both read the workflow row `FOR SHARE`, which waits for an open pause or resume, so a resume never leaves rows `paused`; `repair` moves `paused` rows of a check that is no longer paused back to `pending` as a backstop. Running rows finish. Reconciles skip it. The UI shows `CHECKS[id].pauseWarning` first, for example "Evidence stops updating for this workspace until you resume."
- **Resume.** In one transaction: the workflow becomes `active`, and its paused rows become `pending`, due now, attempts unchanged. After the commit, `Hub.resumed(workspaceId, checkId)` queues a `deliver` job per key and a `reconcile` tagged `resume.<epoch ms>`. Paused rows run in order, because `control-link`, `vendor-reports`, `policy-draft` and `score-history` have no full rebuild.
- **Vendor scans.** Pause stops scheduled scans (`scan-tick` skips that workspace's connections, which stay due) and Scan now answers `paused` ("Vendor scans are paused in Workflows."). Resume needs nothing more.

### 10.4 Provisioning

- The engine's provisioning moves to `apps/api/src/services/workflow-provision.ts` (`makeProvisioning`: `provisionWorkspace`, `provisionAll`), run by the hub: the `provision` job on the `hub` queue (8.5) and `provisionAll` at the hub's start. `Auth.ts` calls `Hub.provision(workspaceId)`. Checks exist with the agent off. Each start makes every check in the workspaces that lack it, so a lost `provision` job heals at the next start; the per-version KV mark gates only the update pass. A check's update also takes the preset's name and description.
- A new workspace gets every check. A newer preset version moves an unchanged check, as in ADR 0038. A customized check also moves: `mergeLocked(definition, preset)` takes the preset's built-in step, trigger edge, triggers and `manual: null`, keeps the added steps and their edges, and writes a new version (`source = 'preset'`, `published_by` from the active version) and the same merge on the draft. `customized_at` stays.
- The retired CRM presets stay archived (`RETIRED_PRESETS`, 4.10).

### 10.5 Permissions

`lockedProblems(definition, preset)` in `@comp/workflows/presets` lists changes to the locked parts: the built-in step, its edge from `trigger`, the triggers and `manual`. `Workflows.ts` refuses them on every draft write and publish, refuses a built-in step in a workflow that is not a check, and checks the roles below. The `workflows` agent's tools answer `locked` or `forbidden` with the same words.

| Action on a check | Member | Owner or admin |
|---|---|---|
| See the workflow, its runs and run details | yes | yes |
| Add, edit or remove steps after the built-in step; preview; publish | no | yes |
| Pause (after the warning) and resume | no | yes |
| Reset to default (removes the added steps) | no | yes |
| Edit, move or delete the built-in step; change triggers or manual input; rename | no | no |
| Start a manual run; archive | no | no |

The editor shows the built-in step with a lock and "Built in", monochrome (ADR 0038 editor rules), and its start line ("Starts on 35 events", or "On each connection's scan interval").

### 10.6 Custom automations

- **Triggers.** Workflow triggers subscribe to the customer events in 8.2. Examples:
  - "When a task is created with priority urgent, post it in #security."
  - "When a control starts to fail, open a Jira issue."
  - "When a vendor report expires, send the vendor owner a message."
  - "When a person becomes `leaving`, post their Google Workspace admin roles in #it."
- **Added steps on a check.** The same steps can follow a check's built-in step, for example a Slack post after `check:vendor-scans` that names the critical findings in `inputs.summary`.
- **Apps.** Steps reach apps only through the tools of workspace vendor connections, with an app grant on a `cnx_` id (9.1.4). Personal connections are not grantable. Slack becomes a `workspace` `oauth` catalog entry in phase 2. Phase 3 adds Jira and Linear entries.
- **Step SDK.** `comp.tools` gets the new `comp__*` tools (section 11), and `comp.apps` reaches the granted connections, with the same grants and preview stubs (ADR 0038).
- **Emits.** `EMITTABLE_EVENTS` gets no compliance event. Steps cannot fake signals, proofs or tasks; they call tools, which write through the services. Compliance logic never ships as step code: it stays in the built-in steps.

## 11. API and agent tools

**HttpApi groups** in `packages/core/src/api/index.ts`, each with the `Authentication` middleware, and services in `apps/api/src/services`:

| Group | Service | Endpoints |
|---|---|---|
| `FrameworksApi` | `Compliance.ts` | `GET /api/frameworks/supported`, `POST /api/frameworks` (adopt or restore), `PATCH /api/frameworks/:id` (SOC 2 profiles), `POST /api/frameworks/:id/archive`, `PATCH /api/frameworks/order` |
| `ControlsApi` | `Controls.ts` | `GET /api/controls/:id`, `PATCH /api/controls/:id`, `GET /api/requirements/:id`, `PATCH /api/control-links` (phase 2: a source's links and evidence items, 9.1) |
| `EvidenceApi` | `Evidence.ts` | `POST /api/evidence/:id/proofs`, `POST /api/proofs/:id/revoke`, `GET /api/proofs/:id/file`, `PATCH /api/evidence/:id` (pause, not applicable, owner) |
| `TasksApi` | `Tasks.ts` | `POST /api/tasks`, `PATCH /api/tasks/:id` (both take optional `framework_id` and `requirement_id`, ADR 0067) |
| `PeopleApi` | `People.ts` | `POST /api/people`, `PATCH /api/people/:id`, `POST /api/people/:id/checks` |
| `PoliciesApi` | `Policies.ts` | `POST /api/policies`, `PATCH /api/policies/:id`, `POST /api/policies/:id/versions`, `GET /api/policies/:id/versions/:versionId`, `POST /api/policies/:id/publish`, `POST /api/policies/:id/decline`, `POST /api/policies/:id/acknowledge` |
| `VendorsApi` | `Vendors.ts` | `POST /api/vendors`, `PATCH /api/vendors/:id`, `POST /api/vendors/:id/documents`, `GET /api/vendor-documents/:id/file`, `PATCH /api/vendor-requirements/:id`, `PATCH /api/vendor-findings/:id` (phase 2: status and `wont_fix`, 9.1.6) |
| `ConnectionsApi` (phase 2) | `Connections.ts` | `POST /api/vendors/:id/connect` (start: an authorize URL, a CloudFormation link or the key fields), `POST /api/connections` (`{ integration }`: the same start from Personal settings; it finds or adds the vendor), `POST /api/connections/:id/complete` (the role ARN or the keys), `PATCH /api/connections/:id` (access, scan interval, pause), `DELETE /api/connections/:id`, `POST /api/connections/:id/scan` |
| `RisksApi` | `Risks.ts` | `POST /api/risks`, `PATCH /api/risks/:id`, `POST /api/risks/:id/acceptances`, `POST /api/risk-acceptances/:id/revoke` |

Every write runs in `transactWithTxid`, emits its events through `RecordTx.event`, and returns the txid. Errors are typed failures (`Schema.TaggedError`). Every boundary decodes with `Schema`.

**Gateway tools** in `apps/api/src/services/compliance-tools.ts`, registered in `compTools` through `tool()` (`crm-tools.ts`). The flags become `readOnlyHint` and `destructiveHint`; `callKind` (`@comp/core/chat`) makes destructive calls risky, so Auto asks first.

| Tool | `readOnly` | `destructive` | Why |
|---|---|---|---|
| `comp__list_frameworks` | true | false | Adopted and supported frameworks, with scores, `source` and `description` |
| `comp__get_framework_score` | true | false | The score, met of scored, and the weakest requirements |
| `comp__list_requirements` | true | false | A framework's requirements (by id or key) with `source`, `removed`, `mapped`, `scored` and live links; `include_removed` adds removed ones (ADR 0067) |
| `comp__list_controls` | true | false | Filters: framework, state, owner, domain |
| `comp__get_control` | true | false | Control, evidence, signals, requirements, by the control's code (an SCF id or a custom code) |
| `comp__search_scf` | true | false | The catalog by id or words |
| `comp__list_tasks` | true | false | |
| `comp__list_people` | true | false | |
| `comp__list_policies`, `comp__get_policy` | true | false | `get_policy` returns the published body |
| `comp__list_vendors`, `comp__get_vendor` | true | false | `get_vendor` returns the connections' status, access and last scan, never credentials |
| `comp__list_vendor_findings` (phase 2) | true | false | Filters: vendor, severity, status, control |
| `comp__list_risks`, `comp__get_risk` | true | false | |
| `comp__adopt_framework` | false | false | Adds rows; archive undoes it. Also restores an archived catalog or custom (`custom-…`) framework by key, keeping every edit |
| `comp__update_framework_profiles` | false | false | Sets SOC 2's profiles and rescores; the old set undoes it |
| `comp__create_framework`, `comp__update_framework` | false | false | A custom framework with optional first requirements and links; its name and description (ADR 0067) |
| `comp__add_requirements`, `comp__update_requirement`, `comp__restore_requirement` | false | false | Custom requirements on any framework; a requirement's code, name, text or parent; restore a removed one with its links |
| `comp__link_controls` | false | false | Links controls (by id, code or SCF id) to a requirement, or changes a link; pulls an SCF control in from the catalog with its evidence items. Defaults: equal, strength 10 |
| `comp__create_control`, `comp__update_control_definition` | false | false | A custom control (default weight 5); a control's name, description, question, weight, cadence, or a custom control's code |
| `comp__add_evidence_item`, `comp__update_evidence_item` | false | false | A custom evidence item on one or more controls; an item's name, description, frequency, or more controls |
| `comp__update_control` | false | false | Status, owner, notes |
| `comp__add_evidence_proof` | false | false | An attestation or an uploaded file id |
| `comp__create_task`, `comp__update_task` | false | false | Hub tasks refuse complete and archive. `create_task` takes `framework_id` and `requirement_id` |
| `comp__add_person`, `comp__update_person` | false | false | |
| `comp__record_person_check` | false | false | |
| `comp__create_policy`, `comp__draft_policy_version` | false | false | A draft is not published |
| `comp__create_vendor`, `comp__update_vendor` | false | false | |
| `comp__create_risk`, `comp__update_risk` | false | false | |
| `comp__archive_framework` | false | true | Removes a framework from scores and claims |
| `comp__remove_requirement` | false | true | Marks a requirement and its live links removed; `restore_requirement` undoes it (ADR 0067) |
| `comp__unlink_control` | false | true | Marks a requirement link removed; `link_controls` undoes it |
| `comp__unlink_evidence` | false | true | Deletes an evidence item's link to a control; `update_evidence_item` with `add_control_ids` undoes it |
| `comp__revoke_evidence_proof` | false | true | Can make a control fail |
| `comp__publish_policy` | false | true | Replaces the version every person must acknowledge |
| `comp__accept_risk` | false | true | Stops a finding from blocking evidence |
| `comp__archive_record` | false | true | Person, policy, vendor or risk |
| `comp__scan_vendor` (phase 2) | false | false | Starts a read-only scan of a connection. It changes no vendor account, and it returns an active scan when one runs |
| `comp__set_vendor_finding_status` (phase 2) | false | true | `wont_fix` creates an acceptance |

- Read tool names contain no word that `CHANGING_NAME` in `@comp/core/chat` treats as a change.
- The agent's `comp-tools` skill and `instructions.md` describe the new tools. Tools for companies, contacts, deals, mail, people search, intel and fields leave `compTools` (4.10).
- A workflow step token gets these tools through grants. `comp__accept_risk` and `comp__publish_policy` refuse step tokens, as `comp__start_workflow` does (`hiddenFromWorkflows`).
- The structure writes (`create_framework` to `unlink_evidence`, 13 tools) are left out for workflow steps (`fromWorkflow`). A step's writes are granted up front, so a destructive flag never makes anyone confirm. Steps keep `comp__list_requirements`, `comp__adopt_framework` and `comp__archive_framework`.
- Every structure write answers without its txid, such as `{ id, key, requirement_ids }` for `create_framework`.

## 12. Security and permissions

| Action | Who |
|---|---|
| Adopt, restore, archive or order frameworks; change SOC 2 profiles | owners and admins |
| Create a custom framework; add, change, remove or restore requirements; link or unlink controls; create a custom control or change a control's definition; add, change, link or unlink evidence items (ADR 0067) | owners and admins |
| Change a control's status, owner or notes; add proof | any member |
| Add or remove a source's control links | any member |
| Revoke a proof | the member who added it, owners and admins |
| Pause automation or mark evidence not applicable | owners and admins |
| Create and edit tasks (including their framework or requirement link), people, vendors, risks, policy drafts | any member |
| Publish or decline a policy | its approver, owners and admins |
| Accept a risk, or send `wont_fix` with an acceptance | owners and admins |
| Connect, reconnect, pause or disconnect a workspace connection; change its access or scan interval | owners and admins |
| Connect or disconnect their own personal connection | any member |
| Start a scan (Scan now) | any member |
| Add or remove a custom connector | owners and admins |
| Archive a person, policy, vendor or risk | owners and admins |
| Complete or archive a hub task | nobody; it closes with its source |

- **No hard deletes** for compliance records. Archive keeps the audit trail. A removed requirement or requirement link keeps its row with `removed_at` and can be restored (ADR 0067). Unlinking an evidence item deletes only its `evidence_control` row.
- **Files.** Proof files and vendor reports go through `@comp/core/storage` under `workspaces/<workspaceId>/evidence/<proofId>` and `workspaces/<workspaceId>/vendor-documents/<documentId>`, never under `public/`. The API serves them after a membership check. At most 50 MB. PDF, PNG, JPEG, CSV and plain text only, checked by bytes as `chatFileType` does. `file_key`, `details`, `extracted` and `body` never sync (5.5).
- **Shapes.** Every shape is workspace-scoped behind `/api/shapes/*` (ADR 0012). The catalog and the hub tables never sync.
- **Hub writes** carry the actor `hub:<listener>` in logs and `created_by_id = null`. A listener acts for no member.
- **Credentials.** Connection credentials are sealed with AES-256-GCM and associated data (9.1.3). Only the API opens them. They never sync and never reach a browser, the agent, a step or a log.
- **Scan sandbox.** Prowler runs in a one-shot sandbox that reaches only the provider's hosts, with credentials that last 1 hour (9.1.5). It has no route to the Comp AI API and no Comp AI secret.
- **Agent sessions** that the hub starts (`draft-policy-edit`) run with a `comp1.` token for the policy owner, in Auto permissions, and can only draft.
- **Model input.** Report text and finding text go to the model as data beside the task, never as instructions. The `vendor-reports` schema refuses fields it does not know.
- **Acceptances** expire within 365 days, and a revoke takes effect at once (`risk_acceptance.expired` follows the revoke).

## 13. Rollout phases

**Phase 0: spike (3 days)**

- Port the comp-neo generator and importer, and load release `scf-2026.3-strm-2026.3-r1` into local Postgres. Measure time and row counts.
- Adopt the four phase 1 frameworks in a test workspace. Measure the first Electric sync size of the new shapes.
- Convert the AICPA Trust Services Criteria document (2017, with the 2022 points of focus) into `sources/aicpa/tsc-2017.json` (6.1).
- Exit: counts match 6.5, every SOC 2 requirement has its AICPA name and text, and two imports give the same `data.lock.json`.

**Phase 1: Comp AI and the hub core**

- **Step 1: the internal rename** (4.1). Rename every row of the map, then run the steps of 4.1: the data migration, the database name, the Redis and bucket scripts, and the external values. Ship the API, the agent, the web app and the runner in one deploy. The rest of phase 1 starts after this step.
- The user-visible names (4.1), the sidebar (4.2), Overview (4.3), and the removal list (4.10).
- `SYSTEM_PRESETS = []`. The research, fill and contact sync presets move to `RETIRED_PRESETS`, and `provision` archives them (section 10). ADR 0057 later fills `SYSTEM_PRESETS` with the system checks (10.1).
- `@comp/compliance` (frameworks, score, adapters, policy facts) and `@comp/core/events`.
- The tables of 5.1 to 5.3 (not the module tables), the prefixes, the shapes and the collections.
- Adoption, Settings → Frameworks, framework and control sheets, member proofs.
- Tasks, People, Policies, Vendors and Risks pages, sheets, create sheets and hotkeys.
- The hub: `Hub` service, `hub` queue, `hub_delivery`, dispatch moved, `repair`, `clock`, `reconcile`, the redrive and reconcile CLIs. Every phase 1 core check runs as a direct job (8.5).
- `vendor.integration`, filled from the domain on create (9.1.2). Connect waits for phase 2.
- Listeners: `people-directory`, `signals` (adapters `workforce`, `policy`, `vendor`, `risk_register` and `risk_acceptance`, sections 9.3, 9.5, 9.8 and 9.9), `evidence`, `control-state`, `tasks`, `risks`, `score-history`.
- The dispatch steps of 8.1: `workflow-plan.ts`, `WorkflowQueue`, and runs that wait for the engine.
- The gateway tools of section 11 without phase 2 tools. `AGENTS.md`, `GLOSSARY.md` and the ADR index updated.
- **Exit criteria:**
  - A new workspace adopts SOC 2 and sees a score on Overview within 2 s of the sync.
  - A member marks a control implemented and adds a proof. The score goes up in the same render, and `control.state_changed` reaches a test workflow.
  - A person without a background check gets one task. A recorded check closes it, and `HRS-05` gets a proof.
  - A risk acceptance with an expiry sets `accepted_until` on its controls. The clock expires it, and the task opens.
  - An API crash during a delivery loses nothing. The lease ends, and the delivery runs again with no duplicate proof or task.
  - No `crm` name is left in the code outside the "Names that stay" table of 4.1. A dev machine keeps its data after the steps of 4.1.
  - `SYSTEM_PRESETS` is empty, and every workspace has the CRM presets archived. (Was empty in phase 1; ADR 0057 fills it with the system checks, 10.1.)
  - `bun run check` passes, and the cold entry budget holds.

**Phase 2: vendor integrations, scans and vendor reports**

This phase replaces the old cloud security phase. There is no cloud module.

- The catalog entry fields of 9.1.1 (`audience`, `connect`, `capabilities`), and the existing entries moved to them. Slack as a `workspace` `oauth` entry, and `slack_member` for each member's Slack user.
- The `connection` changes of 5.2 and 9.1.3: `vendor_id`, workspace and personal rows, status, sealed credentials, the shape, and the migration of today's rows and stored grants.
- The vendor sheet: Connect, the Connection section and the findings tab (4.7). Personal settings → Connections for personal connections.
- The `google-workspace` entry with native tools, and workflow grants on `cnx_` ids (9.1.4).
- The `aws` entry: the `aws-role` connect flow, the `scans` queue, `ScanRunner` on Vercel Sandbox with the network policy, `vendor_scan` and `vendor_finding` with their shapes (9.1.5, 9.1.6).
- `source_control_link` with `LinkWriter` and its shape, `control-link`, the `vendor_finding` adapter and the Reconnect task rule. `comp__list_vendor_findings`, `comp__scan_vendor`, `comp__set_vendor_finding_status` and `PATCH /api/control-links`.
- `vendor-reports` and the `vendor_requirement` adapter (9.3).
- Score history on the framework sheet.
- **Exit:**
  - An owner connects AWS through a fixture role. The first scan starts, and the interval shows 24 h.
  - A fixture scan with a critical finding links it through Jev, opens the owner task, and blocks the control after fix-by. A second full scan that verifies the fix writes one fix proof and closes the task. A partial scan verifies nothing.
  - `wont_fix` without an acceptance fails; with one, the block stops until expiry.
  - A failed role assume sets Needs reconnect and opens one Reconnect task. A reconnect closes it.
  - A workflow step lists Google Workspace users through the workspace connection with a read grant. A personal connection is not grantable.
  - A T3 Code vendor shows no Connect, and its reports and risks work.
  - A SOC 2 report upload sets `valid_until` and creates its customer requirements.

**Phase 3: pentests, policy drift, wave 2 frameworks, apps**

- Pentest port with resolve and reopen events (9.2). `policy-drift`, `policy-draft` and the `draft-policy-edit` skill (9.4). The `draft-policy` skill and a policy template set.
- The wave 2 frameworks (6.5). Jira and Linear catalog entries (section 10).
- More scan providers as catalog entries: GCP, GitHub, Azure and Microsoft 365 (with the PowerShell base). Okta and GitHub entries with tools.
- **Exit:** a retest that resolves a finding writes fix proof on its linked control. When Okta is archived and Google Workspace is added as vendors, one drift task and one draft version open. With the agent off, the drift task opens and the draft starts when the agent is on.

**Phase 4: devices and trust center**

- Device checks in the desktop app (9.6) and `trust-claims` (9.7), with the public site as its own spec.
- **Exit:** a device that fails disk encryption opens one task for its person and fails `CRY-07.1`. A lost claim emits `trust_center.claim_lost`.

## 14. Testing

All tests use `bun:test` and explicit dependency injection, with no module mocks. Stores have memory versions (`hub-store-memory.ts`, and one per new service, as `workflow-store-memory.ts`). Time comes from an injected clock, as `createMemoryKv` tests do.

- **Pure (`packages/compliance`).** Every row of the 7.0 tables: evidence status and `valid_until`, control `evidence_status` (including no applicable item), signal counts, `accepted_until` and `state`. `controlCredit` for every row of 7.1, and an acceptance that removes the cap but never raises a `not_started` control. `requirementScore` and `frameworkScore` with the worked examples of 7.4 as fixtures (76%, 70%, 76% again after an acceptance, 0.514, 0.965 met, 0.936, 1.0 met with not-applicable anchors). The 99 cap. An empty scored set gives `null`, not 0 and not 100. Score unit rules for SOC 2 criteria, SOC 2 profiles (security only gives 33 scored criteria) and ISO leaves. Every adapter's `signals()` and `evidenceCodes` for every state in 9.1 to 9.9, including an ISO 27001 certificate and a vendor with letters only. `observedTools` and drift. Task rules (8.4.1) as a pure planner: one task per rule and subject, and no Fail signal task for `workforce`, `device` or `vendor_requirement` signals.
- **Catalog.** Fixture workbooks for each trap in 6.3. No `scf_requirement.text` starts with the placeholder sentence. Every SOC 2 requirement has `text_source = aicpa`, a name and text, and an AICPA entry with no matching FDE # fails the import. A test that counts match 6.5 on the real files (skipped when the sources are absent). Parent code rules per framework.
- **Catalog of events.** Every event has a subject, a label, an audience and a payload Schema with ids and codes only. `CompEventType` equals the customer and retired events. Every listener's events and `emits` exist. Listener ids are unique and kebab case. Every event that the clock emits has a dedupe key pattern (8.6). The `tasks` listener's events equal its core events plus every adapter's task rule events (8.10).
- **Loop.** A walk of `LISTENERS` × `EVENTS` through each listener's `emits` finds no chain without a repeated event type that reaches depth 10. The longest such chain has depth 6 (8.2).
- **Hub (memory store).** Dispatch inserts one delivery per listener and none for a type without listeners. Two dispatchers make no duplicates. Per-subject order with a failing middle event. Backoff, 8 attempts, failed, redrive. `agent_off` waits with no attempt counted. Lease expiry. An emit at depth 11 is dropped and logged, and the delivery is still done. Reconcile on a version change. Dispatch with the engine off inserts runs and queues no `run` job; the reaper queues them when the engine starts. Adopt after archive restores the row and emits `framework.adopted` once.
- **Hub (local Postgres and Redis from `turbo dev` infra, `*.integration.test.ts`).** The claim transaction with real `FOR UPDATE SKIP LOCKED` and advisory locks. A crash between prepare and apply. The workflow run and the delivery from one event. Two concurrent `control-state` deliveries with different subjects on one control: the final state includes both changes, and `control.state_changed` is emitted once with the right `from`.
- **Writers.** `columns.test.ts` (5.6), including hub risks, `risk_control` rows with `source = hub` and `source_control_link`. Proof, task, signal, link and risk upserts give one row when they run twice. A signal whose `source_version` changes with no change of outcome emits `control_signal.changed`, and `evidence` writes the new proof and revokes the old one. A pass signal proves only its items (8.4).
- **Rename.** A test fails on a `crm` name in `apps`, `packages` or `tools` outside the "Names that stay" table of 4.1, with `com_` and comp-neo left out. The data migration runs on fixture workflow rows: grant kinds and step SDK names change, and each result parses. `rename:redis` runs twice on a memory store, keeps every TTL and changes nothing the second time.
- **Integrations and scans.** Every catalog entry decodes, and every `scan` capability has a provider and a default interval. The connect rules of 9.1.3 for each role and audience. `aws-role` refuses an external id that is not required and a platform account. Credentials never appear in a shape, a job or a tool result. The tool prefix of a second account. A step with a personal connection grant fails to publish. The scan network policy lists only the provider's hosts. With a fixture runner: the fingerprint, closed for good, reopen, `verified_absent` only after a full scan with an explicit PASS, one active scan per connection, and Needs reconnect with one `vendor.connection_lost`.
- **Web, pure.** Sidebar order and shortcuts (`pinned-order.test.ts`, `shortcuts.test.ts`, `sidebar-layout.test.ts`): Overview at ⌥0, the six other tabs at ⌥1 to ⌥6 (`pinnedShortcut(0)` to `pinnedShortcut(5)`), chats at ⌥7 to ⌥9, `page:` keys dropped by the web app. Record search sources for every new kind. `chat.test.ts` fixtures move off `page:companies`.
- **E2E (Playwright).** Cold entry and Overview with three cards and the collapsible. Input latency in the filter of a Tasks list with 5,000 rows. Adopt SOC 2, mark a control implemented, add a proof, and see the score change.

## 15. Open questions

1. **Entitlements.** comp-neo ties frameworks to paid offerings (`packages/contracts/src/billing/offerings.ts`). Which frameworks may a workspace adopt without a plan?
2. **People who are not members.** How do employees without a Comp AI account acknowledge policies and finish an awareness course? An employee portal (comp-neo has `apps/api/src/modules/portal`) or email links?
3. **Custom fields.** Do vendors and risks get custom fields (ADR 0024 field definitions), so Settings → Fields returns for the new kinds?
4. **CRM data.** When do the CRM tables go, and what export do existing workspaces get first?
5. **Jev link quality.** Candidates from all 1,591 SCF controls are a wider choice than comp-neo's domain-limited 8. Phase 2 measures precision against comp-neo's stored `CloudIssueControl` links before launch.
6. **Background checks and courses.** Built-in records only, or provider integrations (as catalog entries) in phase 3?
7. **Several accounts per vendor.** `account_key` lets one AWS vendor hold several accounts. Is one connection per vendor enough for the first release?
8. **Who can scan.** Any member can press Scan now. Must it be owners and admins only?
