# Memory sync

Status: implemented (2026-11-28). Issues 01–07 are resolved.
Owner: Lewis
Decision: ADR 0037 (accepted).
Builds on: ADR 0012 (Electric behind the API), 0014 (memory in Supermemory), 0017 (`memory_fact`), 0026 and 0029 (graph core), 0030 (BullMQ).

## 1. Summary

The Knowledge tab is the only part of a record sheet that waits on the network. Its graph and source list are API reads that call Supermemory. This spec moves memory onto the sync engine:

- Postgres holds a read-only copy of every memory: its sources (`memory_source`, new) and its facts (`memory_fact`, extended).
- Electric syncs both to the client through the API, one shape each per workspace.
- The client draws the graph from local rows with `useLiveQuery`, through one pure builder shared with the API.
- The API keeps the copy current. A BullMQ job copies a memory after each write and keeps copying while a source is processing. The browser never polls.

Supermemory stays the store. It reads facts out of sources and answers semantic search. Writes still go through `/api/memory/*` and `/api/agent/memory/*`.

## 2. Goals and non-goals

**Goals**

- A record's Knowledge tab opens from local data, with no request.
- New facts, forgets and source status changes show live in every open tab.
- ⌘K finds contact and deal facts, as it does workspace and company facts.
- One graph builder for the API and the client, so both draw the same graph.
- Remove the client memory data warm-up, the graph and knowledge polling, and the Redis graph cache once the synced graph ships.

**Non-goals**

- Changing where facts are read out or searched. Supermemory keeps both, and semantic search (`/api/memory/search`) stays a request.
- Optimistic writes to the copy. Notes, forgets and deletes go through the API; the copy follows.
- Moving the agent's memory reads (recall, `agent.knowledge`) to the copy. That is a possible follow-up.
- Profile entries (Supermemory's lasting summary). They stay a store read for the agent.

## 3. Data model

Prisma 8, `packages/core/src/prisma/contract.prisma`. Ids are Supermemory's (an id exemption, as in ADR 0017).

**`memory_source` (new)**

| Column | Type | Notes |
|---|---|---|
| `id` | text, pk | `<owner id>:<Supermemory document id>` (`copiedSourceId` in `@crm/core/memory`). The owner is the record, or the workspace for its own memory. Supermemory ids are unique only in one memory: every research source is `website-research`. `storeSourceId` gives the store id back for the graph builder and the source sheet. |
| `workspace_id` | text, fk cascade | |
| `company_id`, `contact_id`, `deal_id` | text, nullable, fk cascade | At most one is set; all null for the workspace's own memory |
| `kind` | text | The store's kind (`website_research`, `research`, `member_note`, `agent_fact`, `chat`, `email`), or `source` when the store has none |
| `title` | text | |
| `summary` | text, nullable | |
| `status` | text | `processing`, `done`, `failed` (one rule: `statusOf` in `supermemory.ts`) |
| `created_at`, `updated_at` | timestamptz | Supermemory's times |
| `synced_at` | timestamptz | Server only |

Indexes: `workspace_id`; each record column. Source text is not copied; the source sheet still fetches it.

**`memory_fact` (extended)**

Add `source_id` (fk to `memory_source`, cascade, nullable for facts with no source), `contact_id`, `deal_id`, `is_latest`, `is_forgotten`, `version` and `updated_at`. Keep `company_id`, `text`, `is_static`, `created_at` and `synced_at`.

- Forgotten facts stay in the copy with `is_forgotten = true`. The graph draws them; ⌘K skips them.
- The 500-facts-per-memory cap stays (newest first). Sources are capped at 60 per memory, the graph's current limit.

## 4. Sync

`apps/api/src/http/sync-proxy.ts`, following ADR 0012:

- `memorySourcesSync(workspaceId)`: `memory_source WHERE workspace_id = $1`. Columns: every column above except `synced_at`.
- `memoryFactsSync(workspaceId)`: extend the current column list with `source_id`, `contact_id`, `deal_id`, `is_latest`, `is_forgotten`, `version`, `updated_at`.
- Paths in `@crm/core/api`: `MEMORY_SOURCES_SYNC_PATH` (new) and `MEMORY_FACTS_SYNC_PATH` (existing).

Client (`apps/web/src/lib`):

- `memory-sources.ts`: a `perWorkspace` collection, like `memory-facts.ts`.
- `memory-facts.ts`: the new columns on `MemoryFactRow`. ⌘K filters `is_forgotten` out and adds contact and deal facts to its fact section (they open the record's sheet on its Knowledge tab).
- Workspace switches and sign-out release both through `perWorkspace`, as today.

## 5. One graph builder

Move `toMemoryGraph`, `linkToCore`, `anchorOf` and the core rules (research is the core, else a contact's or deal's oldest source, else a drawn `MEMORY_CORE_ID`) from `apps/api/src/services/Memory.ts` to `@crm/core/memory` (client-safe, no store code).

- The input becomes rows: sources plus facts, plus the core's kind and title.
- The API maps `GraphSource[]` to the same rows, so its tests and any agent use keep working.
- The client calls it in `MemoryView` with the rows for one record, and the record's name from the synced record collection. A rename shows at once.
- Move the builder's tests from `Memory.test.ts` to `@crm/core/memory` as they are.

## 6. Keeping the copy current

`apps/api/src/services/Memory.ts` plus a new BullMQ queue next to the research queue (`research-bullmq.ts` pattern, Bun's `RedisClient` through `createBunRedisClient`).

- **Copy job** `memory-copy`, keyed by namespace (BullMQ job id = namespace, so a burst of writes makes one job). It reads sources and facts from the store and replaces that memory's rows in one transaction (upsert present rows, delete missing ones).
- **After each write**, the service queues the job. Writes are: `write()` (notes, research, agent remember, briefs), `forgetFacts`, `deleteSource`, and `companyRemoved`. `companyRemoved` queues no job: the foreign key cascade removes the company's rows.
- **While a source is processing**, the job queues itself again with backoff: 4 s, 8 s, 15 s, then every 30 s, stopping after 10 minutes. A source still processing after that stays `processing` in the copy until the next write or refresh.
- **Forgets and deletes** also update the copy in the same request (flag the fact, delete the source's rows), so they show on the next sync message without waiting for the job.
- **Revisions Supermemory makes on its own** are picked up by the existing 15-minute freshness: a read of a stale memory, or ⌘K's `POST /api/memory/refresh`, queues the copy job (`refreshCopy` is gone; reads and refresh only queue). The web app no longer reads memory, so reads are now the agent's. Refresh queues at most 8 stale memories per call: the workspace's own, then contacts and deals whose copy still shows a source `processing` (`MemoryMirror.unsettled`), then companies.
  - Deferred: revisions that Supermemory makes on its own to a settled contact or deal memory show only after the next write to it or an agent read. Reason: refresh would need one Kv read per contact and deal on each ⌘K open (about 1,100 in the section 9 workspace). Add it if members see stale contact or deal facts.
- **Backfill**: a one-time job copies every memory with no rows (contacts and deals included), a few at a time per workspace. The `Memory` layer starts it 30 s after the API starts. The Kv key `memory:backfill:v1` (TTL one year) lets only the first API instance run it; a failure deletes the key, so the next start tries again. It queues each memory with no `memory_source` rows (every workspace, and live companies, contacts and deals). In each workspace, 4 jobs start at once and the next 4 wait 10 s more. To run it again, delete the key and restart the API.
- **Limits**: one global BullMQ concurrency of 8 copy jobs (open question 4). There are no per-workspace slots.
- **What the job reads**: the store's graph read (the 60 newest sources, with their facts, also forgotten and older versions) and the current facts list (`listFacts`). Facts from older sources go in with no source, so ⌘K still finds them. At most 500 facts, newest first. Only new or changed rows are written, so Electric sends nothing for rows that stay the same.
- Generation counters (`memory:gen:<ns>`) stay: the copy job reads the generation before it reads the store and writes only if it is unchanged, so a job that races a write never overwrites newer rows. That race was found and fixed for the fresh key on 2026-11-28.

## 7. Client changes

- `MemoryView` reads sources and facts for its target from the synced collections and builds the graph locally. It renders the graph with no pending state once the collections are ready; a never-synced workspace shows the skeleton until the first sync message.
  - `useMemoryRows` in `apps/web/src/lib/memory-sync.ts` filters both collections to the target with `useLiveQuery` (the record's column, or all record columns null for the workspace's own memory). `syncedMemoryGraph` in `lib/memory-graph.ts` maps the rows to the builder's rows (store source ids through `storeSourceId`, newest first) and calls `toMemoryGraph`. The core's title is the `subject` the sheet passes: the name from the synced record, or the workspace's name. A rename shows at once.
  - `warmMemory` preloads the canvas chunk and lays the graph out in the worker from the synced rows (`loadMemoryRows`, which uses `queryOnce` and so starts the collections' sync if no page has). It sends no request to the API.
  - The `/settings/memory` loader starts both collections' sync through a dynamic import (`preloadMemory`), so TanStack DB stays out of cold entry.
  - `expectUntil` is gone from `MemoryView`, `RecordKnowledge` and the company and contact sheets: it only timed the poll. New research arrives through sync.
- `enabled` (memory switched off) is on the session payload (decision for open question 3). better-auth's `customSession` plugin in `createAuth` adds `memoryEnabled` to `/api/auth/get-session`. The API passes `memoryEnabled` (a non-blank `SUPERMEMORY_API_KEY`, `supermemoryKey` in `Memory.ts`). Every page loads the session first (the `_authed` guard), so `MemoryView` reads it from the cache with `memoryOn` (`lib/session.ts`) and sends no request. A session without the field counts as on. The client's `sessionQuery` type does not change: a changed session type breaks the router's route-context types.
- Remove: `knowledgeQuery` and `memoryGraphQuery` from the Knowledge tab, `warmMemoryQueries`, both 4 s polls, and the data half of `warmMemory` (keep the canvas chunk preload on idle and on tab intent).
- Keep: `memorySearchQuery` (semantic search) and `memorySourceQuery` (source text in the source sheet).
- Workspace Memory (`/settings/memory`) uses the same view with the workspace target.

## 8. API changes

- Remove the web app's use of `GET /api/memory/graph` and the Redis graph cache once the client ships. Keep the endpoint until the agent no longer needs it, or delete it if nothing calls it.
  - Done (issue 07): nothing but the web app called it, so the endpoint, `MemoryService.graph` and the `memory:graph:*` cache are removed. The `MemoryGraph` schema stays in `@crm/core/api` as the type `toMemoryGraph` builds.
- Keep the knowledge cache only if `agent.knowledge` still reads the store after this ships.
  - Kept: `agent.knowledge` still reads the store (open question 2). The member reads `GET /api/memory` and `GET /api/memory/{companies,contacts,deals}/:id` stay, though the web app no longer calls them.
- `Memory` tests: the copy job writes rows for each writer; processing sources requeue with backoff; a racing write wins; forgets and deletes update rows in the request; backfill copies contact and deal memories. Use `createInMemoryStore` (its `markProcessing` and `settle` hooks exist) and an injected clock.

## 9. Size and cost

- Rows per workspace: at most 60 sources and 500 facts per memory. A workspace with 200 companies, 1,000 contacts and 100 deals, each with about 20 facts, syncs about 26,000 fact rows. Measure the shape's initial sync time and payload on a realistic workspace before accepting the ADR.
  - Not measured yet: no local workspace has that many rows. ADR 0037 was accepted on the open question 1 decision (one workspace-wide shape each). Measure it on the first realistic workspace, together with `warmMemory`'s one-shot filtered query (`loadMemoryRows`) over the same rows.
- If the fact shape is too large: keep ⌘K on a trimmed workspace-wide shape (`id`, record columns, `text`, `is_forgotten`) and open a per-record shape (`workspace_id = $1 AND <record>_id = $2`) for the graph on sheet open. That costs a short wait on first open and keeps the rest of this design.
- Supermemory calls scale with writes and processing time, not with page views. Opening a graph no longer calls Supermemory.

## 10. Rollout

1. Schema and copy (issues 01–03). The copy fills in the background; nothing reads the new columns yet.
2. Shapes and the shared builder (issues 04–05).
3. Client switch (issue 06), behind nothing: the old reads are removed in the same change.
4. Clean-up (issue 07) after a release with no regressions.

Done differently: issues 01–07 land in one change on the `memory-sync` branch. The web app stopped calling the graph endpoint in issue 06, and nothing else called it, so issue 07 did not wait for a release.

## 11. Open questions

1. Is a workspace-wide fact shape small enough (section 9), or do facts need per-record shapes from the start? Decided: one workspace-wide shape each for sources and facts, no per-record shapes now. The measurement in section 9 is still to do.
2. Should `agent.knowledge` read the copy too? It would make `crm__get_contact` and `crm__get_deal` faster, but the copy has no profile entries. Decided: no change; `agent.knowledge` keeps reading the store.
3. Where does `enabled` live for the client (section 7)? Decided: on the session payload (`memoryEnabled`, through better-auth's `customSession`).
4. Does BullMQ's per-workspace slot model (ADR 0031) apply to copy jobs, or is one global concurrency limit enough? Copy jobs are cheap but call Supermemory. Decided: one global concurrency of 8 (`COPY_CONCURRENCY`), no per-workspace slots.
