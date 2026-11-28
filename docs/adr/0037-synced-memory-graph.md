# 0037: Memory syncs like CRM records, so graphs open from local data

**Status:** accepted (2026-11). Extends [0017](0017-memory-fact-copy-for-search.md) from a ⌘K copy of
workspace and company facts to a full copy of every memory: sources, facts and their state, for
the workspace, companies, contacts and deals. Supermemory stays the store
([0014](0014-workspace-and-company-memory.md)); the copy is still read-only and the `Memory`
service is still its only writer. Spec: `.scratch/memory-sync/spec.md`.

## Context

Every other part of a record sheet reads synced collections and is ready at once. The Knowledge
tab is the exception: its graph and source list come from `/api/memory/graph` and
`/api/memory/{,companies,contacts,deals}`, which call Supermemory (one list plus one read per
source). To make it feel instant we added an idle and hover warm-up in the client, a Redis cache
with a generation counter in the API, and a 4 s poll while a source is processing. That works,
but:

- the first open of a memory still waits on the network, and every open re-reads it;
- new facts arrive by polling from each open tab, not live;
- three layers (warm-up, Redis cache, polling) do what the sync engine already does for records;
- ⌘K lists workspace and company facts only; contact and deal facts are not copied.

`memory_fact` (ADR 0017) already copies facts into Postgres and syncs them through Electric, and
the `Memory` service already refreshes that copy after writes. It lacks what the graph needs: the
sources, which source each fact came from, a fact's forgotten and latest state, and contact and
deal memories.

## Decision

- **Copy whole memories.** A new table `memory_source` holds each memory's sources (Supermemory's
  document id, workspace, the record it is about, kind, title, summary, status, times). `memory_fact`
  gains its source, contact and deal, `is_latest`, `is_forgotten`, `version` and `updated_at`.
  Forgotten facts stay in the copy, flagged, because the graph draws them; ⌘K skips them.
  Contact and deal memories are copied too, so ⌘K finds their facts.
- **They sync like records.** Two Electric shapes per workspace through the API
  (`/api/shapes/memory-sources`, `/api/shapes/memory-facts`), row-filtered by workspace, columns
  fixed, `synced_at` and source text kept on the server (ADR 0012). The client holds them in
  `perWorkspace` collections and draws the graph with `useLiveQuery` filtered to the record.
- **One pure graph builder.** `toMemoryGraph` and its core rules (ADR 0026, 0029) move to
  `@crm/core/memory` and take rows, so the API (agent, tests) and the client draw the same graph.
  The core's title comes from the synced record, so renames show at once.
- **The API follows processing sources, not the browser.** Supermemory has no webhooks. After
  each write, the `Memory` service queues a copy job for that memory on BullMQ (ADR 0030). The job
  copies the memory, and while any source is processing it runs again with backoff (4 s, then
  longer, for up to 10 minutes). Reads and ⌘K's `POST /api/memory/refresh` still refresh copies
  older than 15 minutes, which picks up facts Supermemory revises on its own.
- **Writes stay where they are.** Notes, forget, delete source and research still go through
  `/api/memory/*` and `/api/agent/memory/*`. A forget or delete updates the copy in the same
  request, so the change shows on the next sync message; other writes show as their job copies
  them. The client does not write the copy optimistically.
- **What goes away** once the synced graph ships: the client's data warm-up for memory (the canvas
  chunk preload stays), the graph and knowledge polling, the Redis graph cache, and
  `/api/memory/graph` for the web app. The agent's reads (`agent.knowledge`, recall) keep using the
  store or move to the copy in a later change; profile entries stay a store read.

## Consequences

- A record's graph opens from local data with no request, and new facts and status changes
  appear live in every open tab.
- The shapes grow with the workspace: at most 60 sources and 500 facts per memory. A workspace
  with many records syncs more rows than it does today. If that becomes too large, facts can move
  to a per-record shape opened on sheet open, with ⌘K reading a trimmed column set.
- Copy jobs add load on Supermemory proportional to writes, not to page views. Page views stop
  calling Supermemory at all.
- The copy can lag Supermemory by up to one job interval while a source processes, and by up to
  15 minutes for revisions Supermemory makes on its own. Today's graph has the same lag through
  its cache.
- A schema migration adds `memory_source` and the new `memory_fact` columns; contact and deal
  copies need a one-time backfill job.
- Only the web app called `/api/memory/graph`, so the endpoint and its Redis cache are removed.
  The knowledge reads and their cache stay, because `agent.knowledge` still reads the store.
