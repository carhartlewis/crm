# 07: Remove the graph endpoint and its cache

Status: resolved
Blocked by: 06
Spec: ../spec.md (section 8)

After a release with no regressions: drop the web app's graph reads, the Redis graph cache and, if nothing calls it, `GET /api/memory/graph`. Keep the knowledge cache only if `agent.knowledge` still reads the store. Mark ADR 0037 accepted and update AGENTS.md's Memory section.

Done when: no code reads `memory:graph:*`, and AGENTS.md describes the synced memory.

## Comments

- Callers of `GET /api/memory/graph`: only the web app called it before ticket 06. `apps/agent` uses `/api/agent/memory/*` only, and no other package or test called it. So I deleted the endpoint:
  - `HttpApiEndpoint.get("graph", ...)` is gone from `MemoryApi` in `packages/core/src/api/index.ts`. The `MemoryGraph` schema stays as the type that `toMemoryGraph` builds; its comment now says that the client builds it from the synced copy.
  - The `graph` handler is gone from `apps/api/src/http/routes.ts`.
- `apps/api/src/services/Memory.ts`:
  - `MemoryService.graph` is gone, with the Redis graph cache: `cachedGraph`, `decodeCachedGraph`, the `GraphSourceRow` schema and the `graph` key in `markStale`. No code reads or writes `memory:graph:*` now. Old keys expire through their one-hour TTL.
  - The knowledge cache stays, because `agent.knowledge` still reads the store (open question 2). The generic `readCache` is now `cachedKnowledge` (same rules: generation key, soft reload after 60 s, nothing cached while a source is processing, Kv failures fall back to the store), under `memory:knowledge:<ns>:<generation>`.
  - `graphRows` now always makes copied source ids (only the copy job uses it). `target` no longer returns `about`. The comments of `describe` and `GRAPH_SOURCES` no longer refer to the endpoint.
  - The member knowledge reads (`GET /api/memory`, `GET /api/memory/{companies,contacts,deals}/:id`) stay. The web app no longer calls them, but they share the code path with `agent.knowledge`.
- `apps/api/src/services/Memory.test.ts`:
  - The tests that read the graph through the endpoint now draw it from the copy: a `drawn()` helper runs the queued copies, takes one memory's rows from the in-memory mirror, maps ids with `storeSourceId`, sorts newest first, and calls `toMemoryGraph`, as the web app does. The assertions did not change (sources with their facts, search points back at the source, delete removes a source, a contact's or deal's first note is the core, the agent's research replaces the last and becomes the core).
  - "is refused for a company outside the workspace" now checks `knowledge` and `search`.
  - Removed: the graph rows of the cache tests, "a forgotten fact shows as forgotten in the graph at once" (the copy test "forgetting a fact flags it in the copy at once" covers it), and "a renamed record's graph shows the new name" (the client takes the name from the synced record).
  - Rewritten: "workspaces never share cached knowledge" and "with the Kv down, reads come from the store" use knowledge only.
  - New: "a fact is flagged by the next copy when flagging it at once fails" (a new `forgetDown` setup option).
- Docs:
  - AGENTS.md "Memory (ADR 0014)": the sentence about contact and deal memories is replaced. The section now describes the synced copy (`memory_source`, `memory_fact`, one shape each per workspace, `perWorkspace` collections), the local graph through `toMemoryGraph`, `memoryEnabled` on the session, the copied source ids, the `memory-copy` job, and ⌘K with contact and deal facts.
  - ADR 0037 is accepted (2026-11), with a consequence that records the endpoint removal. ADR 0017's status says "Superseded in part by 0037". Both rows in `docs/adr/README.md` are updated.
  - GLOSSARY.md: **Memory** includes contacts and deals, **Memory graph** is drawn from the copy, and a new **Memory copy** entry.
  - The spec status is implemented, and section 8 records what was done.
- Verification: `bun check --no-script` passes in apps/api, packages/core and apps/web. `bun test` passes in apps/api (316 tests; ticket 06 had 332, and the difference is the removed graph cache tests) and packages/core (179 tests). oxlint (`--deny-warnings`) and biome are clean on the changed TypeScript files.

