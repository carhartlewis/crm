<!-- intent-skills:start -->
## Skill Loading

Use the repository’s installed Intent. If it is unavailable, report the missing dependency instead of downloading a replacement.
Before editing files for a substantial task:
- Run `bunx --no-install --package @tanstack/intent intent list` from the workspace root to see available local skills.
- If a listed skill matches the task, run `bunx --no-install --package @tanstack/intent intent load <package>#<skill>` before changing files.
- Use the loaded `SKILL.md` guidance while making the change.
- Monorepos: when working across packages, run the skill check from the workspace root and prefer the local skill for the package being changed.
- Multiple matches: prefer the most specific local skill for the package or concern you are changing; load additional skills only when the task spans multiple packages or concerns.
<!-- intent-skills:end -->

<!-- BEGIN:turborepo-agent-rules -->

# This is NOT the Turborepo you know

Turborepo configuration, task behavior, and CLI commands can vary between installed versions and may differ from your training data. Resolve the `turbo` package from this file's directory or relevant workspace; in monorepos, it may not be visible from the repository root. For example, run `node -p "require.resolve('turbo/package.json')"` from a workspace that depends on `turbo`.

Read `docs/README.md` inside that installed package first, then read the relevant pages from its `docs/` directory before changing Turborepo configuration or commands. Heed deprecation notices. These bundled docs match the installed package version and are available without network access.

This block is written and re-added by `turbo` before repository-scoped commands when an AI agent is detected. In the Turborepo source repository, its template is defined in `crates/turborepo-cli/src/cli/agent_guidance.rs`. Removing the managed block while updates are enabled means a later qualifying invocation will add it again. Set `"agentGuidance": true` in the root `turbo.json` or `turbo.jsonc` to opt in; this does not remove an existing block. Keep the block committed with your work to avoid an uncommitted change on the next agent invocation.
<!-- END:turborepo-agent-rules -->

## Engineering workflow

- Use the Bun canary channel (`bun upgrade --canary`, 1.4.5 minimum) and the committed lockfile. Read `docs/engineering.md` before tooling, CI, UI, or performance work.
- Run `bun run check` after changes and fix failures. It runs lint, formatting validation, typechecks, tests, and builds concurrently.
- Oxlint owns linting; Biome owns formatting (`bun run fmt`). Do not add overlapping ESLint/Prettier policies to new packages.
- Use `bun:test`, explicit dependency injection, and meaningful behavior tests. Never commit focused tests or silence errors to pass checks.
- Add a `check-types` script using `bun check --no-script` in each new source package. Register actual build outputs and dependencies with Turbo.
- Keep UI appearance in component variants/theme tokens. Use layout classes at call sites and maintain per-app shadcn discovery settings.
- Preserve installed skills as vendor content. Do not format or lint `.agents/skills/` or `.claude/skills/` or run their example tests.
- After adding or upgrading a dependency that ships agent skills (TanStack Router/DB, `@electric-sql/client`, `react-doctor`), run `bunx @tanstack/intent install` so the version-matched skills are wired in. Prefer these over registry copies. `effect` and `eve` ship docs instead: read `node_modules/effect/AGENTS.md` and `node_modules/eve/docs/README.md`.

## Product and architecture

Comp AI, a desktop-first compliance platform (ADR 0053). Optimise for keyboard and mouse first; touch must work but is secondary.

### Workspaces

- `apps/web`: React 19 client, bundled and served by Bun (`Bun.serve` HTML imports and `bun build`). No Vite.
- `apps/api`: Effect backend (HTTP API, auth, writes, Electric shape proxy).
- `apps/desktop`: Electron shell. It loads the web app and adds a small preload bridge (`@comp/core/desktop`). Run with `turbo dev --filter=@comp/desktop` (web and API start alongside via `with`).
- `apps/agent`: eve agent workspace (ADR 0038). `agents/comp` powers AI chat, research and agent steps; `agents/workflows` writes workflows and runs their code steps. Deployed, each is a named mount (`/eve/comp/v1/*`, `/eve/workflows/v1/*`); in dev they listen on 2000 and 2011. The API joins paths with `agentRoute` (`AGENT_URL`, `WORKFLOWS_AGENT_URL`). Code shared by both goes in `apps/agent/shared`. Read `node_modules/eve/docs/README.md` before writing Eve code.
- `packages/ui`: shared shadcn/ui components (Tailwind v4 tokens and variants). Consumers import `@comp/ui/<component>`.
- `packages/core`: shared domain code with explicit subpath exports. Client-safe: `@comp/core/api` (Effect HttpApi contract, schemas, `Authentication` middleware definition) and `@comp/core/auth/client`. Server-only: `@comp/core/auth` (better-auth factory), `@comp/core/db` (Prisma 8 client), `@comp/core/kv` (Redis KV and preloader), `@comp/core/brand` (context.dev logos; key injected as `CONTEXT_DEV_API_KEY` in the API). Never import server-only subpaths from `apps/web`.
- `packages/compliance`: the compliance catalog and rules (spec `.scratch/compliance-hub/spec.md`, ADR 0053, ADR 0054). `@comp/compliance/frameworks` (client-safe) lists the frameworks a workspace can adopt; `@comp/compliance/sources` (server-only) checks the SCF and STRM workbooks in `sources/` against `sources/manifest.json` (`bun run sources:manifest` rewrites it). The fixed value sets of the compliance tables are in `@comp/core/compliance`, and the event catalog with its payload schemas and dedupe keys in `@comp/core/events` (`@comp/workflows/events` re-exports it).
- Local infrastructure is part of the Turbo graph. `turbo dev` (or any `--filter` that includes `@comp/api`) runs `//#infra:up` (`docker compose up -d --wait`: Postgres 17 with logical replication on 55432, Redis on 56379), then `@comp/core#db:migrate` (refuses non-local database hosts unless `ALLOW_REMOTE_MIGRATE=1`), then the servers. Use Turbo commands, not ad-hoc scripts. Copy each `.env.example` to `.env`; `bun run infra:down` stops the containers. A machine that ran the `crm` project moves to `comp` once with `bun run infra:rename`, `bun run rename:redis`, `bun run rename:storage` and `bun run rename:data` (ADR 0053); the volumes keep their `crm_*` names.
- The web dev server is `https://localhost:3000` over HTTP/2 (`apps/web/src/dev-tls.ts`, an mkcert certificate in `.certs/` made by `setup:env`). Over HTTP/1.1 the browser's six connections per host are all held by Electric shapes and the chat stream, and other requests wait seconds. Keep dev on HTTP/2.
- Internal packages are Turborepo Just-in-Time packages: `exports` point at `.ts`/`.tsx` source, there is no package build step, and the app bundler compiles them. Do not author `.js`/`.mjs`/`.cjs` files; config files are TypeScript or JSON.
- Apps depend on packages only through declared `workspace:*` dependencies and public exports. Never import another workspace's `src/` by path.

### Effect

Before writing Effect code, read `node_modules/effect/AGENTS.md` and the installed source. Effect v4 APIs differ from older training data. Model errors as typed failures, inject services through layers, and validate every external boundary with `Schema`.

### Data and sync

- Prisma 8 (`@prisma/orm-postgres`, release candidate) owns the schema and every migration, including better-auth's tables, in `packages/core/src/prisma/contract.prisma`. Use the `prisma-8` skill; it overrides anything you remember about Prisma 7 (`schema.prisma`, `@prisma/client`). Commit the emitted `contract.json`/`contract.d.ts` and `migrations/`. Never reset or drop a database. better-auth reads and writes through the same `pg.Pool`; keep its tables in sync with `getAuthTables` when auth plugins change.
- Record ids come from `createId(ID_PREFIXES.<table>)` in `@comp/core/ids` (`com_` + 24 base62 characters; ADR 0016). Never `crypto.randomUUID()` for a record. Validate with `isRecordId`, which also accepts the UUIDs of older rows. better-auth tables keep their own ids.
- Postgres is the source of truth. Use TanStack DB collections synced through ElectricSQL for CRM records so reads, filters, and sorts are local (`useLiveQuery`).
- Writes are optimistic. Collection mutation handlers call the Effect API, which writes in a transaction and returns the Postgres `txid`; the client awaits that txid before dropping optimistic state. Server rejection rolls back.
- Electric shapes are requested through the Effect API so auth and row filtering stay server-side. Never expose the Electric service directly.
- Each shape fixes its table, row filter and, where a table holds secrets or bulk data, its columns (`connection.credentials` and `skill.files` never sync). Per-workspace collections go through `perWorkspace` in `apps/web/src/lib/sync-collections.ts` so workspace switches and sign-out release them. See ADR 0012.
- Use TanStack Query (one shared `QueryClient`, one `queryOptions` definition per resource) only for data that is not synced: search, AI, third-party APIs.

### Workspaces

- A workspace is a better-auth organization (organization plugin, table `workspace`). In UI copy and new code, say "workspace"; better-auth's API stays `organization.*`.
- The schema (`workspaceSchema`) and the name and website rules (`normalizeWorkspaceName`, `normalizeWebsite`) live in `@comp/core/workspace`. The server plugin enforces them in `organizationHooks`; the web form uses the same functions for inline errors.
- Signed-in users without a workspace go to `/setup-workspace`. Sign-in activates the most recently joined workspace (session `create.before` hook). Workspace deletion is disabled.
- Invitation emails are not configured yet; add `sendInvitationEmail` with an email provider before enabling invites.

### Auth and cache

- better-auth via `createAuth` from `@comp/core/auth`, wrapped as the Effect `Auth` service in `apps/api`. better-auth owns `/api/auth/*`; every other endpoint is an HttpApi endpoint, and protected groups use the shared `Authentication` middleware, which provides `CurrentUser`. Other services (the Eve agent) verify sessions by forwarding the cookie to `/api/account/me`, never by reading auth tables.
- Inject the Postgres pool, KV store, secret, base URL, and trusted origins; never read env vars inside `packages/core`.
- Redis through Bun's native `RedisClient` (no client dependency; BullMQ connects through it with `createBunRedisClient`), wrapped by `createRedisKv` with a `comp` key prefix and colon-separated keys. It backs better-auth sessions and rate limits, plus read-through preloading (`createPreloader`) for hot payloads such as the Cmd+K index. Always set a TTL on cached data.
- `BETTER_AUTH_SECRET` must be at least 32 characters; the API refuses to start otherwise (better-auth would silently use its public default secret).
- Keep better-auth's `session.cookieCache` disabled. It lets revoked sessions and deleted users stay valid until the cached cookie expires; Redis already makes the real lookup fast. The web app re-checks the session on window focus (`SessionWatcher`) and returns to sign-in when it's gone.
- Tests use `createMemoryKv` with an injected clock. Do not mock modules.
- Images go through `@comp/core/storage` (server-only): Vercel Blob when `BLOB_READ_WRITE_TOKEN` is set, otherwise S3 through Bun's `S3Client` (local RustFS in compose on 59000, bucket `comp`, only `public/` is anonymously readable). On sign-in, the auth hook copies the Google avatar to `users/<id>/avatar` and gives a workspace without a logo its website favicon (`favicons/<host>`, from Google's favicon service so the server never fetches user-supplied URLs). Only PNG, JPEG, GIF, WebP and ICO are kept. Tests use `createMemoryStorage`. Storage origins must be in the desktop CSP `img-src`.

### Routing, URL state, and prefetching

- TanStack Router with file-based routes. Bun has no router bundler plugin: generate the route tree with `@tanstack/router-cli` and split heavy routes with `.lazy.tsx` files.
- Set `defaultPreload: 'intent'`, `defaultPreloadDelay: 50`, `defaultPreloadStaleTime: 0`. Disable preloading on low-value links.
- Route loaders start critical data while the route chunk downloads. Read it with suspense; give secondary panels their own Suspense boundaries.
- Predict navigation from pointer movement: ForesightJS for primary navigation, plus the native `PointerEvent.getPredictedEvents()` delegate for `a[data-prefetch]` links. Both call the same `router.preloadRoute` entry point, feature-detect, skip `saveData`, and dedupe.
- Use nuqs (TanStack Router adapter) for UI overlay state such as open sheets (`?person=<id>`), tabs, and filters, so every view is linkable and back-button safe. Route-level params that loaders depend on stay in router `validateSearch`. Never write the same key from both.
- Code-split components with `preloadable()` (`@comp/ui/lib/preloadable`), not `React.lazy`: call `.preload()` on deliberate hover, focus, or press (or when idle for keyboard-first tools like ⌘K), and it renders synchronously once loaded instead of waiting a scheduler tick. Load rarely used tools on demand.
- ForesightJS runs with `setDataAttributes: false`: its default `data-active`/`data-status` attributes collide with component variants and TanStack Router.

### Connections (ADR 0013)

- Members manage apps in Personal settings → Connections (`/settings/connections`) and skills in Workspace settings → Workspace Skills (`/settings/skills`). The old `/connections` URL redirects.
- `@comp/integrations` holds the catalog of connectable apps (remote MCP servers), generic MCP OAuth (`./oauth`) and the gateway (`./gateway`). Add an app with one catalog entry; never add per-app scopes or tool lists.
- Access is `read` (tools with `readOnlyHint: true`) or `write` (all tools). OAuth always asks for every scope the server offers.
- Workspace skills: a pinned copy from skills.sh (`@comp/integrations/skills-sh`), shared by the workspace, enabled when added (ADR 0015). The agent loads enabled ones per turn from `/api/agent/skills`.
- Logos for apps and workspaces come from context.dev by domain and are copied into our storage (`ImageCache.logo`); the favicon is the fallback. Never hotlink or bundle vendor logos.
- Upstream tokens stay in the API, encrypted. The agent reaches apps only through `/api/mcp`, with a better-auth MCP token for the `comp-agent` client; keep its eve connection file named `connections`.

### Chats (ADR 0018, ADR 0048)

- `/` is New chat; Home has no sidebar row. The sidebar is New chat, Pinned (pages) and Pinned chats, both one order in the `sidebar` row (⌥1–⌥9 run through pages, then chats), Folders (personal) and Recents (the chats you started). A pinned item shows only in its pinned group. Drag an unpinned chat onto Pinned chats, a folder, or a new place in Recents (`chat-drag.ts`; the Recents order is `sidebar.recent_order`, newer chats go above it). Sidebar rows show Pin/Unpin on hover; other actions live in the page header.
- There are no spaces (ADR 0034, ADR 0048): every chat is private to the person who started it, in the API (`canSee`) and the chat shape (`workspace_id AND created_by_id`, indexed). Anyone else gets Not found. Old `space:` pins are dropped on read and `/spaces` URLs redirect to New chat. Rules live in `@comp/core/chat`; the API enforces them in `Chats`.
- Browsers reach the agent only through `/api/chats/<id>/agent/*`, which checks the chat. The agent accepts only the API (`AGENT_PROXY_SECRET`) plus `localDev()`. Never add a cookie or browser auth to the eve channel.
- The desktop browser relay runs over one WebSocket per end (ADR 0045): the agent stores each batch in Redis and pushes the other side's when it's stored; the desktop's socket uses a single-use ticket from the API, which proxies it and renews it every minute. HTTP long polling (ADR 0043) is only the fallback. Never add a timer poll. Both ends share `@comp/core/browser-relay/link`, and its limits live in `@comp/core/browser-relay`.
- The Browser pane streams over WebSockets (ADR 0047): frames are binary, one in flight per pane (acked once painted), painted to a canvas outside React; input goes straight to agent-browser. Never poll for frames or state.
- In the desktop app a chat's browser is native (ADR 0049): one `<webview>` per tab in `NativeBrowserHost`, a React root outside the router; the pane renders an empty slot and placement is written outside React. The agent drives it with its usual tools over CDP carried by the relay to `cdpConnection` in main, which refuses input while the person has control.
- The native browser must look like Chrome to sites (ADR 0050): Chrome-only user agent tokens, `Sec-CH-UA` hints added in main, Chrome's default permissions, and a tab's debugger attached only while the agent works in it (`lazyDebugger`; detached when the person takes control). Never forward `Runtime.enable` or `Debugger.enable` to a page. Check changes with `apps/desktop/scripts/native-fingerprint.ts`.
- A person's message hands their chat's browser back to the agent (`hooks/browser-control.ts`). Don't make the agent ask them to press Return to agent.
- The chat agent runs on Claude Haiku 5.5 (ADR 0052). Its `browser` tool takes up to ten `steps` per call, answers with agent-browser's real errors and, after a page change, the page itself; its description is the browser guide (no skill). Step logic lives in `@comp/core/browser-steps`, copied into the sandbox. Keep results small and definite: don't add tools or skills the agent must load or call before acting.
- Everything the agent does in Comp AI is an MCP tool on our better-auth gateway (`/api/mcp`): Comp AI's own tools are `comp__<tool>` in `apps/api/src/services/comp-tools.ts` (reads carry `readOnlyHint`; the agent asks before writes). Add new CRM capabilities there, never as agent-local tools.
- Each chat has a permission mode (ADR 0019): Manual asks before changes, Auto only before risky calls, Bypass runs everything. Picking Manual, Auto or Bypass changes every chat the person sees; Plan changes one chat (ADR 0033). Call kinds and decisions live in `@comp/core/chat` (`callKind`, `callDecision`); give every new CRM tool honest `readOnlyHint`/`destructiveHint` annotations.
- In a chat, the agent calls the API (gateway, skills, memory) with `comp1.` tokens it signs for the caller and the chat's workspace (`@comp/core/auth/agent-token`); the API checks membership each time.
- Speed: the API keeps a prewarmed eve session in Redis and caches chat events (`chat:history:<id>`); route loaders fetch history so hovering a chat preloads it. Chat UI is AI Elements in `@comp/ui/components/ai-elements/*`; keep unused parts out (first-view CSS counts every class in `packages/ui`).

### Memory (ADR 0014)

- `@comp/memory` (server-only) holds the memory store interface, the Supermemory adapter, Jev's questions and thresholds, and the recall format. Tests use `createInMemoryStore` from `@comp/memory/testing`.
- One Supermemory namespace per workspace and per company, contact and deal (`memoryNamespace`). The API's `Memory` service is the only writer; it checks membership and keeps `SUPERMEMORY_API_KEY`. Members use `/api/memory/*`, the agent `/api/agent/memory/*` with its MCP token. The agent's reads (`agent.knowledge`, recall) still read the store.
- Members see memory as the memory graph (`@comp/ui/patterns/memory-graph`, loaded with `preloadable()`): Workspace settings → Workspace Memory, and the Knowledge tab of each company, contact and deal.
- Memory syncs like CRM records (ADR 0037). Postgres holds a read-only copy of every memory: its sources (`memory_source`) and its facts (`memory_fact`; forgotten facts stay, flagged). Electric syncs both through the API, one shape each per workspace, into `perWorkspace` collections (`lib/memory-sources.ts`, `lib/memory-facts.ts`). `MemoryView` builds the graph from local rows with `toMemoryGraph` (`@comp/core/memory`) and sends no memory request; `memoryEnabled` on the session payload says whether memory is on. Copied source ids are `<owner id>:<store id>` (`copiedSourceId`): map them back with `storeSourceId` before the builder or the source sheet reads them.
- Only the `Memory` service writes the copy. After each write it queues a `memory-copy` job on BullMQ (job id is the namespace, one global concurrency of 8), which copies that memory and runs again with backoff while a source is processing. A forget or a source delete also changes the copy in the request. The agent's reads and ⌘K's `POST /api/memory/refresh` queue copies older than 15 minutes (refresh: the workspace's own, its companies, and contacts and deals with a source still processing). Never poll memory from the browser.
- ⌘K searches the synced facts of the workspace, its companies, contacts and deals (ADR 0017, 0037), and skips forgotten and replaced facts. A record's fact opens its sheet on the Knowledge tab.
- New workspaces and companies with a domain are researched through context.dev (`@comp/core/brand` `research`) into one `website-research` source.
- A contact's brief (`comp__write_contact_brief`) and a deal's brief (`comp__write_deal_brief`) are saved as that record's research source, the same `website-research` id with kind `research`, so the brief is its graph's core (ADR 0029).
- The agent's `comp` memory slot recalls before each turn and asks Jev (`experimental_decide`, `typesafe-ai/jev` on the AI Gateway, `AI_GATEWAY_API_KEY`) which messages and sent emails become facts. Jev alone decides: chats themselves are never saved (ADR 0021). Judging stays in the agent. Keep the member's words; never summarise them into a fact.
- The memory graph has one core, the workspace or company, that every source links to through its first fact, as in comp-neo. The record's `website-research` source is the core; a drawn `MEMORY_CORE_ID` stands in until it lands (ADR 0026).

### Workflows (ADR 0038)

- A workflow is a graph of steps with triggers (events, schedules, manual) and immutable versions, defined in `@comp/workflows` (`definition`, `graph`, `events`, `presets`, `runner`, `sdk`). The engine is `WorkflowEngine` in `apps/api`, on the `workflows` BullMQ queue; no Trigger.dev. Events go in the `workflow_event` outbox in the same transaction as the change (`RecordTx.event`, `WorkflowEvents.record`).
- Code steps run in the `workflows` agent's sandbox through `invokeTool("run_step")`, with no model. Agent steps are `comp` sessions with a skill, a task and typed `returns`.
- Step code reaches the API only through the step SDK (`comp.tools`, `comp.apps`) and `/api/agent/workflows/step-tool`, with a step token scoped to one step and its grants. Never give step code another credential, route or host.
- Previews make reads real and stub every tool without `readOnlyHint: true` as "would do". An honest annotation on every `comp__*` tool is what keeps a preview from writing.
- System workflows are presets in `packages/workflows/src/presets`, materialized into each workspace. Raise the preset's `version` on every change, or no workspace takes it. Only owners and admins edit, publish, pause or reset a system workflow; the API and the agent's tools enforce it.
- The engine owns `enrichment_status` for `research-*` runs. Never write it from step code or a skill.
- Run, step and item state reach the UI through Electric shapes (they leave out code, inputs, outputs and logs); read those through the API when a run opens. Never poll.
- ⌘K finds every workflow that is not archived by name and description (from the synced `workflow` rows) and has New workflow.
- Browsers reach the `workflows` agent only through `/api/workflows/<id>/agent/*`; its tools call `/api/agent/workflows/<id>/*` with an origin `workflow-editor` token bound to that one workflow.
- The editor UI is `@comp/ui/patterns/workflow`, and it is monochrome: state shows through an icon shape, a word, motion, opacity and stroke style, never a hue or a toned variant (`no-colour.test.ts`). The canvas and its CSS load only with the editor chunk.

### Desktop (Electron)

- Preconnect to the app origin before the window exists (`session.preconnect`). Native addons stay external to the main bundle and are required through `createRequire(<app path>/package.json)`: Bun bakes `import.meta.url` and `__dirname` into the build as source paths.
- Follow the Electron security checklist; `apps/desktop/src/security.ts` holds the tested policy. Keep `contextIsolation`, `sandbox` (plus `app.enableSandbox()`), no `nodeIntegration`, a CSP on the app origin, and deny-by-default permissions. The only webviews are chat browser tabs (ADR 0049): `will-attach-webview` refuses any outside the app window or outside a partition main set up, and `hardenWebview` strips preload and Node and forces sandbox and isolation; their pages browse only through the network guard.
- The renderer only shows the app origin. External links go through `shell.openExternal`, and only `https:` and `mailto:` are allowed.
- The preload exposes a minimal typed bridge, never `ipcRenderer` itself. Every IPC handler checks that the sender is the app's top-level frame.
- Desktop sign-in follows RFC 8252: Google in the system browser (Google blocks embedded sign-in), a loopback redirect to `127.0.0.1`, `state`, and PKCE. The API binds each attempt to the starting browser (HttpOnly nonce) and to a fresh sign-in, hands the app a single-use hashed code, and signs the browser out. The window redeems code + verifier at `/api/auth/desktop/redeem` for its own desktop-only session. Never mint codes from an existing browser session. See `@comp/core/auth/desktop-handoff` and `apps/api/src/services/desktop-handoff.ts`.
- Releases and updates (ADR 0046, ADR 0051): `bun run package` (electron-builder under Node, fuses, Developer ID signing and notarization) stages only the bundle and the haptics addon; release origins come from `COMP_WEB_URL`/`COMP_API_URL` at build time. Nobody tags: `release-desktop.yml` publishes a nightly of `main` every six hours when CI passed and there are new commits (`PAUSE_NIGHTLY` stops it), and a manual `channel=stable` run promotes the latest nightly's commit. Versions come from releases (`release-plan.ts`); raise `apps/desktop/package.json` only to start a minor. electron-updater checks 15 s after launch and every 4 hours on the track the person picked (Stable or Nightly, Profile settings), downloads in the background and installs on quit. Label a PR `preview:mac` for a signed preview build. The web app must tolerate desktop builds without a bridge method.
- Changes reach `main` through pull requests that pass CI (`quality`), squash-merged (ADR 0051).

### React: no direct effects, data before render

- No `useEffect`, `useLayoutEffect` or `useInsertionEffect` (lint: `comp/no-direct-effect`, a local Oxlint plugin in `tools/oxlint`). Follow the `no-use-effect` skill: derive values during render, act in event handlers, reset with `key`, and read browser state through `useSyncExternalStore`.
- **Data before render.** The app is client-rendered by design, so the equivalent of SSR-first loading is route-first: load in `beforeLoad`/`loader` with `queryClient.fetchQuery(queryOptions)` and read with `useSuspenseQuery`. Never fetch in effects.
- The only escape hatch is `useMountEffect` (`@comp/ui/hooks/use-mount-effect`), for subscribing to an external system on mount. Use `useEffectEvent` inside it to read the latest props.
- Forms use TanStack Form with `revalidateLogic` and `onDynamic` field validators that reuse the shared rules from `@comp/core`, and submit through TanStack Query `mutationOptions` (`useMutation`). No hand-rolled field-error or pending state.
- Async actions (sign-in, sign-out, saves, retries) run through `useMutation`. Server calls go in shared `mutationOptions` in `src/lib`. Read pending and error state from the mutation (`isPending`, `onError`), or from a form's `isSubmitting` when it awaits the mutation. Never copy that state into `useState`. When success means the page leaves (a redirect, or guards that re-run), use `loading={mutation.isPending || mutation.isSuccess}`. Never put temporary state (pending, errors) in the URL; nuqs is only for view state that people can link to.
- Routes nest in directories with a `route.tsx` layout. Each pathless layout guards once: `_guest` (signed out), `_authed` (signed in; puts `session` in route context), `_authed/_workspace` (has a workspace). Put new pages under the layout whose guard they need. On a session change, `SessionWatcher` calls `router.invalidate()` and the guards redirect; never navigate by hand for auth state (ADR 0011). Query keys come from `authKeys`; user data is keyed by user id.

### Motion and selection

Global rules. Use the tokens and components; never one-off timings.

- **Tokens** (`packages/ui/src/styles/globals.css`): `ease-out` (`cubic-bezier(0.23, 1, 0.32, 1)`) for UI enter, exit and presses; `ease-in-out` for on-screen movement; `ease-drawer` for sheets. Bare `transition-*` defaults to 150ms `ease-out`. Never `ease-in`. UI motion stays under 300ms; modals, drawers, sheets and toasts are the exceptions.
- **Screens enter** with `animate-enter` (fade plus 8px rise, 300ms), staggered in at most four groups with `enter-delay-1` to `enter-delay-4`. Put it on a wrapper, not on a `@comp/ui` component (lint enforces this).
- **Routes cross-fade** via TanStack Router `defaultViewTransition` (200ms).
- **Buttons** press to `scale-97` (160ms). Async actions use `<Button loading>`, which fades in a spinner, keeps the width, sets `aria-busy` and disables the button. Don't swap labels to "Loading…". Field errors animate in through `FieldError`.
- **Never animate** keyboard-initiated or high-frequency actions (Cmd+K, shortcuts, list navigation). `data-modality="keyboard"` on the root (`@comp/ui/lib/input-modality`) makes overlays, sheets and the sidebar snap when a key opened or closed them; add new overlay slots to that rule in globals.css. Overlays animate with transitions on Base UI's `data-starting-style`/`data-ending-style` (interruptible), not tw-animate keyframes; exit is faster than enter. Use the `animate`, `review-animations` and `remove-animations` skills when designing or reviewing motion.
- **Reduced motion** ships with every animation: opacity-only, never zero (`prefers-reduced-motion` rules in globals.css). Spinners keep spinning.
- **Selection:** interface chrome is not selectable, through `select-none` in the component itself: buttons, labels, tabs, badges, kbd, cards, dialogs, sheets, menus, popovers, peeks, tooltips, the command palette, the sidebar, and onboarding screens. CRM content (names, emails, notes, values, record titles) stays copyable: mark it `select-text`, including inside cards. Inputs and textareas are always `select-text`; their placeholders are not (a `::placeholder` rule in globals.css).

### Text wrapping

- Headings and titles balance their lines (`text-wrap: balance`); running text uses `text-wrap: pretty`. `globals.css` applies both to `h1`–`h6`, `p`, `li` and the `*-title` / `*-description` slots of shared components. Text in a `div` or `span` that reads as a title or a paragraph adds `text-balance` or `text-pretty`.
- Menus, popovers and tooltips fit their text: never give them a fixed width that wraps their items.

### Interaction rules

- **Icons:** Carbon only, from per-icon modules: `import close from "@carbon/icons/es/close/16.js"` and `const CloseIcon = carbonIcon(close)` (`@comp/ui/components/icon`). Don't use `@carbon/icons-react`: its bucket modules defeat tree-shaking. The shadcn CLI emits `lucide-react`; convert after `shadcn add`. Lint rejects both.

- **Workspace shell** (`apps/web/src/components/shell`): sidebar with Home and the pinned pages (`lib/pages.ts`; order per user in `lib/pinned-order.ts`), drag-to-reorder with a haptic tick per slot (`reorder.ts`, zero renders while dragging), native scrolling (`overscroll-contain`; only the resize edge rubber-bands), peek cards on hover that warm their chunk and data, the sidebar toggle right after the traffic lights (in the wide sidebar's top row, or leading the page header beside the rail and at phone widths; the header is the window's title bar, and both rows and the traffic lights share one line 30px from the top), and one page width for every page (`PageShell` `standard`, or `full` for chat). Shortcuts live in `lib/shortcuts.ts` (⌘K, ⌘B, ⌘[ ⌘], ⌥0 Home, ⌥1–⌥9 pinned pages), bound with `react-hotkeys-hook` in `components/shell/shortcuts.tsx` (match on `event.code`; pass a deps array). The sidebar is wide or closed; closed is a 56px icon rail on every desktop page (ADR 0035): New chat, the pinned pages (or settings' pages) and the footer, each named in a tooltip. Wide or closed, the sidebar and the page are one surface in the page's colour with a hairline between (no inset card); beside the rail the toggle, search, back and forward lead the page header, and the page keeps that space clear on both sides (`--page-leading`) so the title and content share one column. Below 72rem of window width the rail holds the toggle and search instead (`railControls`, ADR 0036), back and forward stay on ⌘[ ⌘], and the page keeps only its own padding. Only phone widths hide it, in a sheet. Wide-or-closed is one choice for every page, in the `sidebar_state` cookie (no page opens or closes it by itself, except the workflow editor: `SidebarProvider focus` shows the rail there, and the toggle opens it for that page only without saving); the width lives in `sidebar_width` (`@comp/ui/components/sidebar`), not React state. Pinned pages don't reorder on the rail. Its edge (`SidebarRail`) resizes as in Glass: drag 200–400 px (sticks at 256, resists past the limits, closes to the rail past the minimum and reopens when dragged back, also from the rail, a haptic at each), click to close or expand, arrow keys to resize, Escape to cancel; no renders while dragging (`@comp/ui/lib/sidebar-width`).
- **Settings** (`/settings/*`, groups in `lib/settings.ts`): the workspace menu's Settings submenu opens Personal settings (`/settings/account`) or Workspace settings (`/settings`). Inside settings the sidebar swaps from the pinned pages to `SettingsNav`. Pages use `SettingsPage`.
- **Haptics:** `haptic()` (`apps/web/src/lib/haptics.ts`) calls the desktop bridge, which plays the macOS trackpad alignment pattern through the optional `macos-haptics` addon (loaded lazily in main, throttled, a no-op elsewhere). Use it for snaps and slot changes, not for every hover.
- **Card text never wraps.** Titles, descriptions and meta lines stay on one line and truncate (`truncate`, plus `min-w-0` in flex or grid) as the card narrows. `CardTitle` and `CardDescription` do it; custom lines in a card do it themselves, with icons, badges and separators `shrink-0`.
- **Card grids** use `CardGrid` (`@comp/ui/patterns/card-grid`): `grid-cols-cards` columns of at least 30rem from the grid's own width, and cards glide to their new places when the column count changes. Never set card columns from viewport breakpoints.
- **Narrow layouts** switch on the container, not the viewport (the sidebar takes part of the window), at one point: 42rem. `wide-only` / `narrow-only` / `wide-slot` hide and show there. What leaves goes at once, so the layout changes once; what arrives fades in, only while the page reflows from a width change (`data-reflowing`, `@comp/ui/lib/reflow`), never on mount. A data table's toolbar is one row when wide and Table options when narrow, nothing in between. The workflow editor alone adds a second point, 64rem of its own width (ADR 0039): from there the chat and the canvas sit side by side; below it they are Chat / Workflow tabs (`?pane=`).
- **Border beam** (`@comp/ui/components/border-beam`, monochrome) is only for the action the person should focus on, such as the chat composer. Cards are plain by default; set `beam` on a `Card` only when it holds that action. The beam runs only while it has pointer or focus interest.
- **Pages and record lists** use the vms.dev patterns in `@comp/ui/patterns`: `PageShell` (owns `<main>` and scrolling; `SidebarInset` is a fixed frame), `DataTable` with `useListTable` (columns ordered by `kind`, settings-gear column visibility, Filters/Sort, row `…` menu via `RecordRowMenu`, selection with bulk actions, responsive "Table options" at narrow widths), and `RecordSheet` opened through `useRecordSheet` (`lib/records.ts`; the `?sheet=` stack). Don't restyle them at call sites; change the pattern.
- **Hotkeys open sheets from anywhere.** Create sheets are mounted once in the shell (`components/shell/create-sheets.tsx`) with their state in the URL (`?create=<kind>`, `lib/create-sheet.ts`), and their hotkeys are global (`components/shell/shortcuts.tsx`). Each kind has its own ⌥⇧ hotkey that works on any page, outside text fields (where ⌥⇧ letters type characters): ⌥⇧C company, ⌥⇧P contact (person), ⌥⇧D deal (`lib/shortcuts.ts`). ⌥⇧W opens New workflow (`/workflows/new`, a page, not a sheet). ⌘C is always copy. Add new create sheets the same way, with a free ⌥⇧ letter.
- **⌘Enter submits the focused form** everywhere (`components/submit-shortcut.tsx`, mounted at the root; Ctrl+Enter off Apple platforms). Forms submit through `onSubmit`, so they get it for free.
- **Hotkey hints live in tooltips, never inside a button's label.** Wrap every control that has a hotkey in `HotkeyTooltip` (`components/hotkey-tooltip.tsx`): its label plus the keys, as in Glass.
- **List keys** (`components/records/use-list-keys.ts`, pure model in `lib/list-navigation.ts`): j/k/↓/↑ move, g g / ⇧G ends, Enter/o open, x select, ⇧j/⇧k extend, Escape clears, / focuses search. They drive `DataTable`'s `activeRowId` and the table's own selection, and are enabled only while no sheet or dialog is open (derived from that state, including `?create`, not toggled scopes).
- **Synced records**: one TanStack DB collection per workspace (`syncedRecords` in `lib/synced-records.ts`; companies, contacts, deals, deal contacts and activity, ADR 0023), shape URL carries `?workspace=` so caches never cross workspaces, writes are optimistic and await the txid, and `releaseSynced` (`lib/synced.ts`) stops old syncs on workspace switch and sign-out. Route loaders start the sync through a dynamic import so TanStack DB stays out of cold entry.
- **Record sheets open from anywhere.** Every record kind is listed in `lib/records.ts` (`RECORD_KINDS`); its sheet is mounted once in the shell (`components/shell/record-sheets.tsx`) and opens over any page from the sheet stack in the URL (`?sheet=company:<id>,contact:<id>:deals`, as in comp-neo). Only the top sheet shows, in one sheet frame (`RecordSheetHost`) that swaps its content in place; opening a record from a sheet stacks it, and closing it (or Back) returns to the sheet it came from. A sheet opened from inside another sheet (a memory source from a record's Knowledge tab, Add note) is not swapped in: it opens over its parent, at most the parent's width less 6rem (`AdaptiveSheet` works this out itself), with the parent dimmed beside it. A new kind fails type checking until it has tabs, a sheet, a ⌘K search source (`lib/record-search.ts`) and a ⌘K section. Sheets follow the Paper record design: logo or avatar, subtitle and actions in `RecordHeader`, key figures in `RecordStats`, inline editors from `components/records/detail-fields.tsx`.
- **Records fill themselves** (ADR 0025, 0029, 0038): creating a company, contact or deal emits `<kind>.created`, which starts that workspace's `research-<kind>` system workflow; its agent step is a `comp` session in Auto permissions that fills the record. Sure contact facts apply at once through `factOutcome` (`@comp/core/records`), Jev guards values members typed, and photos are copied only from context.dev's media host. Never ask members to approve routine facts. "Fill the rest" is the `fill-field` system workflow (manual, batches of 10, one live run per field, `GET /api/fields/:id/fill/estimate` first). Runs are jobs on the `workflows` BullMQ queue (`WorkflowEngine`, BullMQ on Bun's `RedisClient` through `createBunRedisClient`); there is no research queue. Slots are per workflow (`workflow.concurrency`; the presets set 25 companies, 10 contacts, 2 deals, 3 fills) and 1000 run in all, freed by the agent's `workflow-settle` hook. A record's `enrichment_status` (`pending` queued, `running`, done) is the only status the UI reads, through Electric; the engine writes it, never step code. Never poll the queue.
- **Enrichment answers are shared** (ADR 0028): treg and context.dev answers are cached in Redis with no workspace in the key, so a company or person is paid for once across workspaces. Build context.dev clients only through the API's `Brand` service (it passes the cache); cache provider answers only, never facts, edits or memory.
- **Record fields and logos** (ADR 0023): each kind's editable fields and their normalisers are in `@comp/core/records`; the API and the inline editors use the same functions. Company logos show through `EntityLogo` (`@comp/ui/components/entity-logo`, initials fallback) in tables, sheets and chat replies, never hotlinked.
- **Cmd+K:** shadcn `Command`. Data is prefetched and kept fresh (sync engine, SSE, or polling); results are contextual to the current page. Ranking is ours (`@comp/ui/lib/search-rank`, uFuzzy in tiers; data table search uses the same ranker) with `shouldFilter={false}`. Records are searched from synced collections while typing, never listed. Slight backdrop blur only.
- **AI chat:** stream assistant markdown with `@pierre/words` (`Markdown` with `isAnimating` while streaming). Wrap the composer in `border-beam`'s `BorderBeam` via a `packages/ui` component, not ad hoc in the app.
- **Emoji picker:** preload the catalog on the first `:`; open after two letters at a word boundary; rank exact, prefix, word, then substring; one row per glyph; the caret stays in the editor.
- **Gestures and menus:** zero React renders while dragging (refs and direct style writes). Animate only `transform` and `opacity`. Release continues at gesture velocity; pause or reverse before release springs back. Close animates first and React state catches up a frame later. Respect `prefers-reduced-motion`.

### Renderer and build

- TanStack Redact is the default browser renderer, with React Compiler. Application code keeps standard `react`/`react-dom` imports. Redact ships no Bun integration, so a Bun build plugin remaps those imports to `@tanstack/redact` subpaths and runs the React Compiler Babel step. Keep a build switch that produces a React DOM build from the same commit. The dev server defaults to React DOM for real Fast Refresh (Bun can't hot-accept Redact's aliased runtime modules); `RENDERER=redact turbo dev` uses Redact with full reloads. Check Redact behavior with a build before release.
- Redact renders synchronously. Before each release, compare both renderers on the same commit: time to usable content, and input latency while filtering the largest realistic list. Exercise forms, portals, Suspense navigation, `startTransition`, and `useDeferredValue`. Ship Redact only when cold entry improves and those interactions hold their baseline; otherwise ship React DOM.
- Budgets, Brotli, from the Bun build metafile: 150 kB cold-entry JS, 50 kB route-specific startup JS, 50 kB first-view CSS. CI fails above them. Reserve dimensions for images and make the LCP image discoverable early.
- Field targets: p75 LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1, fully cached navigation to visible content ≤ 200 ms. Report before/after bytes and timings for performance changes.

### Hooks and review

- Lefthook pre-commit (`lefthook.yml`, installed by `bun install`) runs, in order on staged files: Biome format (re-staging fixes), Oxlint with `--deny-warnings`, and pinned React Doctor on changed `apps/web` lines with blocking errors only, telemetry and the network supply-chain scan off. CI repeats everything; hooks are a speed-up, not the gate. `LEFTHOOK=0` skips once.
- Use Playwright for cold entry, warm navigation, and typing while filtering a realistic large list.

## Agent skills

### Issue tracker

Track issues and specs as local Markdown under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Domain docs

Decisions and their reasons are in `docs/adr/` (index: `docs/adr/README.md`); vocabulary is in `GLOSSARY.md`. Read the relevant ADR before changing a decision, and supersede it with a new ADR rather than silently diverging.

Use one shared `GLOSSARY.md` and `docs/adr/` at the repository root. See `docs/agents/domain.md`.
