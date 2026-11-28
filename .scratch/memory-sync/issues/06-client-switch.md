# 06: Knowledge tab reads the synced copy

Status: open
Blocked by: 04, 05
Spec: ../spec.md (section 7)

`MemoryView` builds the graph from the synced collections with `useLiveQuery` and the shared builder, with the core title from the synced record. Remove `knowledgeQuery`/`memoryGraphQuery` from the tab, `warmMemoryQueries`, both polls, and the data half of `warmMemory`. Keep the canvas chunk preload, semantic search and the source sheet's text request. Decide where `enabled` comes from (open question 3).

Done when: opening a warmed or cold record's Knowledge tab makes no memory request, and a new note's facts appear without a reload.
