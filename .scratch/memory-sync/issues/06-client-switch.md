# 06: Knowledge tab reads the synced copy

Status: resolved
Blocked by: 04, 05
Spec: ../spec.md (section 7)

`MemoryView` builds the graph from the synced collections with `useLiveQuery` and the shared builder, with the core title from the synced record. Remove `knowledgeQuery`/`memoryGraphQuery` from the tab, `warmMemoryQueries`, both polls, and the data half of `warmMemory`. Keep the canvas chunk preload, semantic search and the source sheet's text request. Decide where `enabled` comes from (open question 3).

Done when: opening a warmed or cold record's Knowledge tab makes no memory request, and a new note's facts appear without a reload.

## Comments

- `MemoryView` (`apps/web/src/components/memory/memory-view.tsx`) now draws the synced copy:
  - `useMemoryRows` (new `lib/memory-sync.ts`) filters `memorySourcesCollection` and `memoryFactsCollection` to the target with `useLiveQuery`. A record filters on its own column. The workspace's own memory filters on all three record columns being null.
  - `syncedMemoryGraph` (new `lib/memory-graph.ts`) maps the snake_case rows to `MemoryRows`, newest first. It maps the row ids back to the store's ids with `storeSourceId`, so the research source is `website-research` again. Then it calls `toMemoryGraph` from `@crm/core/memory`.
  - The core's title is the `subject` prop: the sheet's synced record name, or the workspace's name on `/settings/memory`.
  - Until both collections are ready, the frame shows its skeleton. `processing` sources drive the "Learning…" copy, as before.
- I removed `knowledgeQuery`, `memoryGraphQuery`, `warmMemoryQueries`, `knowledgePollInterval` and both 4 s polls from `lib/memory.ts`. `memorySearchQuery`, `memorySourceQuery` and the write mutations stay. `recordOf` is now exported.
- `warmMemory` keeps the canvas chunk preload. It also lays the graph out in the worker from the synced rows: `prefetchMemoryLayout` in `components/memory/memory-layout.ts` calls `loadMemoryRows`, which uses `queryOnce`, so it starts the collections' sync if no page has started it. It sends no API request. The call sites (record-sheets idle warm, tab intent, ⌘K) did not change.
- The `/settings/memory` loader no longer fetches the graph. It starts both collections through a dynamic import (`preloadMemory`), so TanStack DB stays out of cold entry.
- `expectUntil` only timed the poll, so I removed it from `MemoryView`, `RecordKnowledge`, `CompanyKnowledge` and the contact sheet.
- Q3 decision: `enabled` is on the session payload.
  - `createAuth` (`packages/core/src/auth/server.ts`) has a new optional `memoryEnabled` dependency and better-auth's `customSession` plugin. `/api/auth/get-session` now answers `{ user, session, memoryEnabled }`.
  - `apps/api/src/services/Auth.ts` passes `memoryEnabled` from `supermemoryKey(config.supermemoryApiKey)`, a new export of `Memory.ts` that the Memory layer uses too.
  - The web reads it with `useQuery({ ...sessionQuery, select: memoryOn })` (`lib/session.ts`). A session without the field counts as on. I did not change `sessionQuery`'s return type, because a changed session type broke the router's route-context types (`useRouterState` select overloads).
- Tests:
  - New `apps/web/src/lib/memory-graph.test.ts` runs the real target filters (`memoryQueries` with injected local-only collections and `queryOnce`) over a workspace with several memories, then builds the graph. It checks only the target's rows, the core rules, the id mapping, newest-first facts, forgotten facts drawn but not counted, loose facts not drawn, and an empty deal.
  - `lib/memory.test.ts` now tests `recordOf`. The old poll and warm tests went with the code.
  - New `packages/core/src/auth/session-payload.test.ts` checks that `memoryEnabled` is in the session payload (on, off, and off by default) and that `activeOrganizationId` still comes through.
- Verification: apps/web, apps/api and packages/core `check-types` pass. `bun test` passes in apps/web `src/lib` (130 tests), apps/api (332 tests), and packages/core `src/auth` and `src/memory` (31 tests). oxlint and biome are clean on the changed files. `bun run build` in apps/web gives cold-entry JS of 126,852 B brotli (budget 150 kB) and first-view CSS of 22,221 B (budget 50 kB).
- I did not do a manual check in a running app. The "no memory request" and "a new note's facts appear without a reload" conditions follow from the code (no `/api/memory` read is left on the tab or warm path, and rows arrive through Electric), but nobody has observed them in a browser.
- For ticket 07: the web app no longer calls `GET /api/memory/graph`, `GET /api/memory` or `GET /api/memory/{companies,contacts,deals}/:id`. The `Knowledge` type's `enabled` is now used only by the agent's reads.
