# 01: Add memory_source and extend memory_fact

Status: open
Spec: ../spec.md (section 3)

Add `memory_source` and the new `memory_fact` columns in `contract.prisma`, emit the contract, and plan the migration (prisma-8 skill). Cascades from workspace, company, contact and deal. Commit `contract.json`, `contract.d.ts` and `migrations/`.

Done when: the migration applies on the local database, check-types passes, and existing `memory_fact` rows keep working for ⌘K.
