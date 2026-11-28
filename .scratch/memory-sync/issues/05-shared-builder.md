# 05: One graph builder in @crm/core/memory

Status: resolved
Spec: ../spec.md (section 5)

Move `toMemoryGraph` and the core rules to `@crm/core/memory`, taking source and fact rows plus the core's kind and title. The API maps its store reads to the same rows. Move the builder's tests unchanged.

Done when: the API's graph output is unchanged (existing tests pass) and the builder has no store or server imports.

## Comments

- The builder is in `packages/core/src/memory/graph.ts`. `@crm/core/memory` exports it through `index.ts`. The `./memory` subpath was already in `packages/core/package.json`, so the exports did not change.
- It exports `toMemoryGraph(spaceId, { sources, facts }, { kind, title })`, `RESEARCH_SOURCE`, and the types `MemorySourceRow`, `MemoryFactRow`, `MemoryRows` and `GraphCore`. `anchorOf`, `withRelations` and `linkToCore` stay private to the module. The only import is `MEMORY_CORE_ID` and the `MemoryGraph` type from `../api/index.ts`, which is client-safe.
- The rows use camelCase. A source row has `id`, `kind` (`string | null`), `title`, `summary`, `status`, `createdAt` and `updatedAt`. A fact row has `id`, `sourceId` (`string | null`), `text`, `isStatic`, `isLatest`, `isForgotten`, `version`, `createdAt` and `updatedAt`. The client (issue 06) maps its snake_case Electric rows to these fields.
- The builder puts facts under their source and keeps the order of the rows. It does not draw a fact with no source, or a fact whose source is not in the rows. `totals` counts only the facts that it draws. `spaceId` is copied onto each fact; the graph component does not read it, so the client can give any string, for example the workspace id.
- `RESEARCH_SOURCE` moved from `Memory.ts` to the builder. `Memory.ts` imports it from `@crm/core/memory`.
- `Memory.ts` has a private `graphRows` function that changes the store's `GraphSource[]` to rows. The `graph` endpoint calls the shared builder with these rows, so its output does not change. Issue 02's copy job can export `graphRows` and use it if it needs the same change.
- The four pure builder tests moved to `packages/core/src/memory/graph.test.ts` with the same assertions. A `rows()` helper changes the old nested fixtures to rows. One new test makes sure that facts with no source, or with an unknown source, are not drawn. The two endpoint tests (the graph through `memory.graph` and the refusal for a company outside the workspace) stay in `Memory.test.ts`.
- Checks: `bun test src/memory` in `packages/core` (10 pass), `bun test src/services/Memory.test.ts` in `apps/api` (75 pass), `check-types` in both packages, and Oxlint and Biome on the changed files.
