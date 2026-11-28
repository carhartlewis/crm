# 03: Backfill every memory

Status: open
Blocked by: 02
Spec: ../spec.md (section 6)

One-time job that queues `memory-copy` for every memory with no `memory_source` rows (workspaces, companies, contacts, deals), a few at a time per workspace.

Done when: a local workspace's memories all have rows, and rerunning queues nothing.
