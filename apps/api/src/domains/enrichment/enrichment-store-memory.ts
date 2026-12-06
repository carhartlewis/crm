/** In-memory `EnrichmentStore` for tests (ADR 0062). Cache entries never expire. */
import { Effect } from "effect";
import type { EnrichmentStoreService, UsageRow } from "./enrichment-store.ts";

/** Members are `workspaceId:userId` pairs; `rows` shows the ledger. */
export function memoryEnrichmentStore(seed: { members: Iterable<string>; markupBps?: number }) {
  const members = new Set(seed.members);
  const rows: UsageRow[] = [];
  const entries = new Map<string, string>();

  const store: EnrichmentStoreService = {
    isMember: (workspaceId, userId) => Effect.sync(() => members.has(`${workspaceId}:${userId}`)),
    markupBps: () => Effect.succeed(seed.markupBps ?? 0),
    record: (row) =>
      Effect.sync(() => {
        rows.push(row);
      }),
    cached: (key) => Effect.sync(() => entries.get(key) ?? null),
    cache: (key, value) =>
      Effect.sync(() => {
        entries.set(key, value);
      }),
  };

  return { store, rows };
}
