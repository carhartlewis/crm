# 02: memory-copy job keeps the copy current

Status: open
Blocked by: 01
Spec: ../spec.md (section 6)

Add the `memory-copy` BullMQ queue (job id = namespace). The `Memory` service queues it after every write; the job replaces the memory's source and fact rows in one transaction, guarded by the generation counter, and requeues with backoff (4 s, 8 s, 15 s, then 30 s, up to 10 minutes) while a source is processing. Forgets and deletes also update rows in the request. `refreshCopy` queues the job instead of copying inline. Copy contact and deal memories too.

Done when: Memory tests cover each writer, processing backoff, a racing write, and forget/delete in the request.
