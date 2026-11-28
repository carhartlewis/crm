# 02: memory-copy job keeps the copy current

Status: resolved
Blocked by: 01
Spec: ../spec.md (section 6)

Add the `memory-copy` BullMQ queue (job id = namespace). The `Memory` service queues it after every write; the job replaces the memory's source and fact rows in one transaction, guarded by the generation counter, and requeues with backoff (4 s, 8 s, 15 s, then 30 s, up to 10 minutes) while a source is processing. Forgets and deletes also update rows in the request. `refreshCopy` queues the job instead of copying inline. Copy contact and deal memories too.

Done when: Memory tests cover each writer, processing backoff, a racing write, and forget/delete in the request.

## Comments

Done (2026-11-28).

- `apps/api/src/services/memory-copy.ts`: the job data (`MemoryCopyJob`: namespace, workspace, record columns, `follows`, `since`), the backoff (`followUp`: 4 s, 8 s, 15 s, then 30 s; it stops when 10 minutes have gone since the first follow-up), `RACE_DELAY_MS` (1 s), `COPY_CONCURRENCY` (8) and the `MemoryCopyQueue` interface.
- `memory-copy-bullmq.ts`: the BullMQ queue and worker. They use Bun's `RedisClient` through `createBunRedisClient`, with the `crm:bull` prefix, as the research queue does. The job id is the namespace. A second enqueue does nothing while the job waits or runs. A write while the job waits out a delay updates the job data and promotes the job, so it runs now with fresh backoff. The worker sets one global concurrency of 8. When a job must run again, the worker calls `updateData`, `moveToDelayed` and then `DelayedError`. I checked this against local Redis on a throwaway prefix.
- `memory-copy-memory.ts`: an in-memory queue for tests. It follows the same rules for one job per memory.
- `memory-mirror.ts`: `FactMirror` is now `MemoryMirror`, with `replace(owner, rows, now)`, `forget`, `removeSource` and `uncopied`. `prismaMemoryMirror(db, pool)` finds one memory's rows by `workspace_id`, `company_id`, `contact_id` and `deal_id` together. Thus workspace facts no longer match contact or deal facts. It writes in one transaction: it deletes missing facts and sources, then upserts only new or changed sources and then facts. Rows that did not change are not written, so Electric sends nothing for them. `forget` sets `is_forgotten`. `removeSource` deletes the source row, and its facts go by cascade. I checked it against `crm_memory_sync` with a temporary script, and then deleted the script and its data.
- `memory-mirror-memory.ts`: an in-memory mirror for tests, with the cascade from a source to its facts.
- `Memory.ts`:
  - `write()`, `forgetFacts` and the new `deleteSource` helper call `afterWrite`, which marks the memory stale and queues the copy. Forget and delete also update the rows in the request. `companyRemoved` queues nothing, because the FK cascade removes the rows.
  - `refreshCopy` is gone. `refreshIfStale` and `refresh` queue jobs and keep the 15-minute fresh key. Reads of any memory (contacts and deals too) queue a copy when the copy is stale.
  - `copy(job)` reads the generation, then the store (`graph(ns, 60)` and `listFacts` pages), then the generation again. If the generation moved, the job writes nothing and runs again in 1 s. After the write it checks the generation again. While a source is processing, or when the store or the database fails, it follows up with backoff. A failure for a record that is gone stops the job. When all sources are read and no write raced it, it sets the fresh key.
  - The layer creates the queue and the worker only when memory is on (`noCopies` otherwise), and now also needs `Postgres`.
- Source row ids: Supermemory source ids are unique only within one memory, because every research source is `website-research`. So `memory_source.id` is `copiedSourceId(ownerId, storeId)` = `<record or workspace id>:<store id>`, and `memory_fact.source_id` uses the same value. `storeSourceId` (new, `@crm/core/memory`) gives the store id back. Ticket 06 must map the rows with it before it calls `toMemoryGraph` (the builder compares with `RESEARCH_SOURCE`) and before it opens the source sheet.
- Tests (`Memory.test.ts`, "the memory copy (ADR 0037)"): each writer queues a copy of its memory; removing a company queues nothing; the copy writes workspace, company, contact and deal rows, and their research sources do not collide; a forget flags the row in the request; a delete drops the source and its facts in the request; the processing backoff is 4 s, 8 s, 15 s, then 30 s, and stops after 10 minutes; a settled source becomes `done` and fresh; a racing write wins; a fresh copy is not queued again until a write or 15 minutes; refresh queues only stale memories; a failed copy tries again unless its record is gone; with the Kv down a copy still writes. The `routes.test.ts` and `connections.test.ts` setups pass `createMemoryMirror().mirror` and `noCopies`.

Review follow-up (2026-11-28):

- Gap: after ticket 06 the web app no longer reads memory. A contact or deal copy that still showed a source `processing` after its job stopped following it (10 minutes) stayed "Learning…" until the next write, because `refresh` listed only the workspace and its companies.
- Fix: `MemoryMirror.unsettled(workspaceId)` (Prisma and in-memory) lists the workspace's memories with a copied source still processing. `refresh` now queues stale memories in this order: the workspace's own, unsettled contacts and deals, then companies (still at most 8). Test: "refresh queues a contact whose copy still shows a source processing".
- Deferred (spec section 6): revisions that Supermemory makes on its own to a settled contact or deal memory show after the next write or an agent read.
