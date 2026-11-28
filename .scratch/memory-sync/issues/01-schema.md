# 01: Add memory_source and extend memory_fact

Status: resolved
Spec: ../spec.md (section 3)

Add `memory_source` and the new `memory_fact` columns in `contract.prisma`, emit the contract, and plan the migration (prisma-8 skill). Cascades from workspace, company, contact and deal. Commit `contract.json`, `contract.d.ts` and `migrations/`.

Done when: the migration applies on the local database, check-types passes, and existing `memory_fact` rows keep working for ⌘K.

## Comments

- `contract.prisma`: new model `MemorySource` (`memory_source`) with the columns in spec section 3. `workspace_id` cascades from `workspace`. `company_id`, `contact_id` and `deal_id` are nullable and cascade from their records. Indexes on `workspace_id` and on each record column. The "at most one record column" rule is not a database check. The copy job (issue 02) keeps it.
- `MemoryFact` gets `source_id` (nullable, cascades from `memory_source`), `contact_id` and `deal_id` (nullable, cascade), `is_latest` (default true), `is_forgotten` (default false), `version` (default 1) and `updated_at` (default `now()`). New indexes on `source_id`, `contact_id` and `deal_id`. With these defaults, the current `prismaFactMirror` (`apps/api/src/services/memory-mirror.ts`) writes rows with no change until issue 02 replaces it.
- Back-relations on `Workspace`, `Company`, `Contact` and `Deal`.
- `@crm/core/ids`: `memory_source` is added to `ID_EXEMPTIONS` (Supermemory's document id). The ids test that covers every contract table passes.
- Emitted `contract.json` and `contract.d.ts` (storage hash `626e7f3d…`). Planned `migrations/app/20261128T1918_memory_sources` from the `db` ref (`58615015…`, the previous tip), with its snapshot. Applied to `crm_memory_sync` with `bun run db:migrate`. This moved `migrations/app/refs/db.json` to `626e7f3d…`. `prisma db verify` passes.
- Checks: `bun run check-types` passes in `packages/core` and `apps/api`. `bun test src/ids` passes. The `memory_fact` shape column list did not change, so ⌘K reads existing rows as before.
- For issue 02: the current mirror's `replace(workspaceId, null, …)` selects every fact with a null `company_id`. When contact and deal facts are copied, that query also matches them. The new writer must key a memory by all three record columns.
