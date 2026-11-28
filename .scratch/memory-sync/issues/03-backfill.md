# 03: Backfill every memory

Status: resolved
Blocked by: 02
Spec: ../spec.md (section 6)

One-time job that queues `memory-copy` for every memory with no `memory_source` rows (workspaces, companies, contacts, deals), a few at a time per workspace.

Done when: a local workspace's memories all have rows, and rerunning queues nothing.

## Comments

Done (2026-11-28).

- `Memory.backfill()` in `apps/api/src/services/Memory.ts`. The `Memory` layer forks it 30 s after the API starts, but only when memory is on.
- Once only: `kv.increment("memory:backfill:v1", 1 year)` must return 1. Thus only the first API instance runs it, and a rerun queues nothing. If the backfill fails, it deletes the key, so the next start tries again. To run it again on purpose, delete `crm:memory:backfill:v1` in Redis and restart the API.
- What it queues: `MemoryMirror.uncopied()`. In Postgres, this is every workspace with no workspace-level `memory_source` row, plus every live (not archived) company, contact and deal with no `memory_source` row. Each workspace's memories start in groups of 4, 10 s apart (BullMQ `delay`). The queue still runs at most 8 copy jobs at once. A write to a memory whose backfill job waits promotes that job.
- A memory with no sources in Supermemory gets no rows. The Kv flag, not the rows, makes a rerun queue nothing.
- Tests: the backfill queues every live memory with no rows, and the fifth memory in a workspace waits 10 s; it skips memories that already have rows, and a rerun queues nothing; with memory off it queues nothing.
- Not done here: "a local workspace's memories all have rows" needs a running API with `SUPERMEMORY_API_KEY`. Check it on the first `turbo dev` with this branch.
