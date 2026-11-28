# Glossary

Shared vocabulary for code, tests, issues and docs. Decisions behind these terms are in `docs/adr/`.

**Workspace**: A customer account in the CRM: a company and its people. Implemented as a better-auth _organization_ (table `workspace`). Say "workspace" in UI copy and new code; better-auth's API keeps the `organization.*` names.

**Member**: A user's membership of a workspace, with a role (`owner`, `admin`, `member`). The creator is the owner.

**Active workspace**: The workspace a session acts in (`session.activeOrganizationId`). Set at sign-in to the most recently joined workspace. Not proof of membership on its own.

**Company**: A CRM record for an organisation a workspace deals with (table `company`): name, optional domain (bare hostname), owner, profile fields, a logo and a primary contact (ADR 0023). Belongs to one workspace; synced to the client through a workspace-scoped shape (ADR 0012).

**Contact**: A person in the CRM (table `contact`), at one company or none, with an owner. Shown as "Contacts" in the UI.

**Deal**: An opportunity with one company (table `deal`): amount and currency, expected close date, owner and a **stage**. The open stages are Demo booked, Qualified to buy, Decision maker in and Contract sent; Closed won, Closed lost and Unqualified close it, and the last two need a reason (`@crm/core/records`).

**Open pipeline**: The sum of open deals' amounts in the reporting currency (USD); deals in other currencies are counted apart.

**Activity**: A note, call, email, meeting or task logged on a company, contact or deal (table `activity`), plus the stage changes the CRM writes. A task can be due and done.

**Shape**: An ElectricSQL stream of the rows of one table that match a filter. The API proxy fixes each shape to the active workspace (ADR 0012).

**txid**: The Postgres transaction id an API write returns. The client keeps its optimistic change until that txid appears in the shape stream.

**Setup**: The `/setup-workspace` step for a signed-in user with no workspace (name + website).

**Session**: A better-auth sign-in, stored in Redis and Postgres and identified by the session cookie. Desktop and browser sessions are separate.

**Desktop handoff**: The desktop sign-in flow (ADR 0007): the system browser signs in with Google, then the app receives a _handoff code_ through its _loopback_ listener and redeems it with its PKCE _verifier_.

**Handoff code**: A single-use, 2-minute code the API gives the desktop app after a fresh sign-in. Stored hashed; only redeemable with the matching verifier.

**Loopback**: The one-shot HTTP listener the desktop app opens on `127.0.0.1:<random port>` to receive the handoff code.

**Guard**: Route `beforeLoad` logic that redirects before render. Each pathless layout guards once: `_guest` (signed out only), `_authed` (signed in; puts `session` in route context) and `_authed/_workspace` (has an active workspace). When the session changes, the app re-runs the guards (`router.invalidate()`) instead of navigating by hand.

**API contract**: The Effect `HttpApi` definition in `@crm/core/api`, shared by server and clients.

**Data contract**: The Prisma 8 schema, `packages/core/src/prisma/contract.prisma`, plus its emitted `contract.json`/`contract.d.ts`.

**Cold entry**: The JS and CSS a first load executes before first render. Budgets: 150 kB JS, 50 kB CSS (brotli), enforced by the web build.

**Renderer**: React DOM or TanStack Redact. Redact in production builds, React DOM in dev (ADR 0002).

**Mount effect**: `useMountEffect`, the only sanctioned effect: subscribing to an external system on mount (ADR 0008).

**Onboarding shell**: The full-window layout for sign-in, setup and route-level states: shader backdrop, app mark, title, content.

**Pinned**: The sidebar group with the workspace's pages (Companies, Contacts, Deals, Workflows), plus the chats a user pinned, in one order per user (the `sidebar` row, ADR 0018). Each user orders it by dragging; ⌥1–⌥9 open the first nine.

**Peek**: The card that opens when you hover or focus a pinned page: what it holds, its shortcut, and the workspace's members. Its code and data load on hover, before it opens.

**Workspace shell**: The signed-in frame: sidebar, title bar, the current page, ⌘K and the global shortcuts.

**Integration**: An app a user can connect, such as Granola or Superhuman: one entry in the `@crm/integrations` catalog, backed by the app's remote MCP server.

**Connection**: A user's link to an integration in one workspace, with an access level. Its OAuth tokens stay in the API, encrypted.

**Access level**: `read` (only the app's read-only tools) or `write` (all its tools). Chosen per connection; nothing is configured per app.

**Gateway**: The MCP server at `/api/mcp` that gives the agent the tools of the user's connections, named `<app>__<tool>`. better-auth MCP issues its tokens (ADR 0013).

**Skill**: Instructions the agent loads when they apply, shared by everyone in a workspace. Copied from skills.sh or written in the CRM; starts enabled; any member can disable it (ADR 0015).

**Custom connector**: A remote MCP server a workspace added by URL. It must support MCP OAuth; it then works like a built-in integration (ADR 0013).

**Memory**: What the CRM remembers about a subject: the workspace's own company, or one company, contact or deal. Stored in Supermemory, one namespace per subject (ADR 0014).

**Research queue**: The BullMQ queue where background research sessions wait for a slot (ADR 0030): a few run at a time per workspace and in all, and a session's end frees its slot. A queued company or contact is `pending` ("Research queued"), then `running` ("Researching") when its session starts.

**Source**: A document memory reads facts from: website research, the agent's research on a contact or deal, a member's note, a chat, a sent email, or a fact the assistant saved. Each has a stable id, so saving it again replaces it.

**Fact**: One statement Supermemory extracted from sources. Members can forget a wrong fact; a newer fact can replace an older one.

**Memory copy**: The read-only copy of every memory in Postgres (`memory_source`, `memory_fact`) that Electric syncs to the client, so the memory graph and ⌘K read local data (ADR 0017, ADR 0037). Supermemory stays the store. Only the API's `Memory` service writes the copy, through the `memory-copy` job after each write.

**Settings**: Pages under `/settings`; the sidebar swaps to their links. Workspace settings (General, Workspace Memory) are shared by every member; personal settings (Profile: name, picture, theme) are the user's own.

**Memory graph**: The canvas of a memory's sources and the facts read from them, drawn from the memory copy, in Workspace settings → Workspace Memory and on the Knowledge tab of each company, contact and deal.

**Jev**: The decision model (`typesafe-ai/jev` on the Vercel AI Gateway) that judges each chat message and sent email: sensitive, lasting, which company, already known, or a correction. Thresholds in `@crm/memory/jev` decide what is kept.

**Chat**: A conversation with the agent (table `chat`), backed by one eve session. Private to the person who started it. Older chats can be in a space (ADR 0018, ADR 0034).

**New chat**: The page at `/`: the composer. It replaced Home. New chats are private.

**Space**: A shared place for chats (table `chat_space`), with a name, description and colour; its chats are seen by its members (ADR 0020). The web app no longer shows, makes or joins spaces, and new chats are private (ADR 0034). Only the API and the schema keep spaces, until a follow-up removes them.

**Space member**: Someone who joined a space (`chat_space_member`). The API still lets members see the space's chats; the web app has no way to join or leave (ADR 0034).

**Folder**: A personal group of chats in the sidebar. Kept in the user's `sidebar` row; teammates never see it.

**Recents**: The sidebar list of the chats you started that are not pinned and not in a folder, newest message first (ADR 0034).

**Prewarmed session**: An eve session the API creates before the first message and keeps in Redis for 10 minutes, so a new chat answers sooner.

**Agent proxy**: `/api/chats/<chatId>/agent/*`. The only way a browser reaches the agent; it checks that the caller may see the chat (ADR 0018).

**Permission mode**: How much the agent may do in a chat without asking: Manual (asks before every change), Auto (asks only before risky calls) or Bypass permissions (runs everything). Picked beside Send (ADR 0019).

**Enrichment**: Filling a record from outside data: a person's work email, phone, LinkedIn, title and photo, or a company's headcount, founded year and key people. Done by the agent through treg's routed lookups (ADR 0027), never by the API on its own.

**Usage event**: One paid lookup (or a free cache hit) for a workspace (table `usage_event`): what it cost us (`cost_micro`) and what the workspace pays (`price_micro`), in micro-USD. The billing ledger (ADR 0027).

**Verified email**: An address whose mailbox check said it accepts mail (`email_status` `valid`). A **catch-all** address is at a domain that accepts any address, so it can't be confirmed; it fills an empty email field but shows as "Catch-all".

**People search**: Finding people who aren't in the CRM yet by a description, a company's domain, a title or a name (`crm__find_people`). Its rows are directory listings until someone adds them.
