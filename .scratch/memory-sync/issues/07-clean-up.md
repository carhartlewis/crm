# 07: Remove the graph endpoint and its cache

Status: open
Blocked by: 06
Spec: ../spec.md (section 8)

After a release with no regressions: drop the web app's graph reads, the Redis graph cache and, if nothing calls it, `GET /api/memory/graph`. Keep the knowledge cache only if `agent.knowledge` still reads the store. Mark ADR 0037 accepted and update AGENTS.md's Memory section.

Done when: no code reads `memory:graph:*`, and AGENTS.md describes the synced memory.
