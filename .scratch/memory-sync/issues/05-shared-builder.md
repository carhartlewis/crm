# 05: One graph builder in @crm/core/memory

Status: open
Spec: ../spec.md (section 5)

Move `toMemoryGraph` and the core rules to `@crm/core/memory`, taking source and fact rows plus the core's kind and title. The API maps its store reads to the same rows. Move the builder's tests unchanged.

Done when: the API's graph output is unchanged (existing tests pass) and the builder has no store or server imports.
