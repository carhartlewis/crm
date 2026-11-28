# 04: Sync sources and facts through the API

Status: resolved
Blocked by: 01
Spec: ../spec.md (section 4)

Add `memorySourcesSync` and extend `memoryFactsSync` in `sync-proxy.ts` (ADR 0012 rules: workspace row filter, fixed columns, no `synced_at`). Add `MEMORY_SOURCES_SYNC_PATH`, the `memory-sources.ts` collection and the new `MemoryFactRow` columns. ⌘K skips forgotten facts and lists contact and deal facts.

Done when: sync-proxy tests cover both shapes, and ⌘K opens a contact fact on that contact's Knowledge tab.

## Comments

- `sync-proxy.ts`: the new `memorySourcesSync(workspaceId)` serves `memory_source WHERE workspace_id = $1`. Its columns are `id`, `workspace_id`, `company_id`, `contact_id`, `deal_id`, `kind`, `title`, `summary`, `status`, `created_at` and `updated_at`. `synced_at` stays on the server. `memoryFactsSync` now also sends `source_id`, `contact_id`, `deal_id`, `is_latest`, `is_forgotten`, `version` and `updated_at`.
- `@crm/core/api` has the new constant `MEMORY_SOURCES_SYNC_PATH = "/api/shapes/memory-sources"`. `routes.ts` adds it to the `synced` table. The route uses the same session and workspace check as every other shape. There is no HttpApi definition for shapes, so nothing else changed.
- `sync-proxy.test.ts` checks the table, the row filter, the parameter and the exact column list of both shapes.
- Web: `lib/memory-sources.ts` holds `MemorySourceRow` and `memorySourcesCollection`. It is a `perWorkspace` collection, so `releaseSynced` stops it on a workspace switch and on sign-out, the same as the others. It has no hook yet. Issue 06 reads it with `useLiveQuery`, filtered to one record. `MemoryFactRow` has the new columns.
- ⌘K: `lib/memory-facts.ts` has two new functions. `isCurrentFact` drops facts that are forgotten (`is_forgotten`) or replaced by a newer version (`is_latest = false`). The old copy held only current facts, so ⌘K lists the same facts as before. `factRecord` maps a fact to its company, contact or deal, with that record's memory target. A company, contact or deal fact opens that record's sheet on its Knowledge tab, and warms its memory as before. The section label uses the record's name from the ⌘K record hits. A workspace fact opens Workspace Memory. Tests are in `lib/memory-facts.test.ts`.
- The ⌘K warm-up still calls `warmMemory` from `memory-view.tsx`. Issue 06 removes the data half of `warmMemory`; this call site then keeps only the canvas preload.
- Verification: `bun test` for `sync-proxy.test.ts` and `memory-facts.test.ts`, `check-types` in `apps/api`, `apps/web` and `packages/core`, oxlint and biome on the changed files. In this worktree, `apps/web` check-types needs the generated `src/routeTree.gen.ts` (`bun run routes`). That file is git-ignored.
