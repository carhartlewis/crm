# 04: Sync sources and facts through the API

Status: open
Blocked by: 01
Spec: ../spec.md (section 4)

Add `memorySourcesSync` and extend `memoryFactsSync` in `sync-proxy.ts` (ADR 0012 rules: workspace row filter, fixed columns, no `synced_at`). Add `MEMORY_SOURCES_SYNC_PATH`, the `memory-sources.ts` collection and the new `MemoryFactRow` columns. ⌘K skips forgotten facts and lists contact and deal facts.

Done when: sync-proxy tests cover both shapes, and ⌘K opens a contact fact on that contact's Knowledge tab.
