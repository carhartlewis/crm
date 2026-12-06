/**
 * The port for enrichment's ledger, membership and shared answer cache (ADR 0027, 0028).
 * `enrichment-store-pg.ts` is the Postgres and Redis adapter; `enrichment-store-memory.ts` the
 * in-memory one for tests.
 */
import type { EnrichmentContract } from "@comp/core/enrichment";
import type { CallUsage, UsageOrigin } from "@comp/core/usage";
import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { Kv } from "../../platform/kv.ts";
import { Postgres } from "../../platform/postgres.ts";
import { pgEnrichmentStore } from "./enrichment-store-pg.ts";

export interface UsageRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly userId: string;
  readonly origin: UsageOrigin;
  readonly contract: EnrichmentContract;
  readonly outcome: CallUsage["outcome"];
  readonly costMicro: number;
  readonly priceMicro: number;
  readonly recordKind: string | null;
  readonly recordId: string | null;
  readonly providerCallId: string | null;
  readonly servedBy: string | null;
}

type Call<A> = Effect.Effect<A, StoreError>;

export interface EnrichmentStoreService {
  readonly isMember: (workspaceId: string, userId: string) => Call<boolean>;
  readonly markupBps: (workspaceId: string) => Call<number>;
  /** Files one call; a retried call keeps its provider call id and is counted once. */
  readonly record: (row: UsageRow) => Call<void>;
  /** A cached answer or verdict, shared by every workspace; null when absent or expired. */
  readonly cached: (key: string) => Call<string | null>;
  readonly cache: (key: string, value: string, ttlSeconds: number) => Call<void>;
}

export class EnrichmentStore extends Context.Service<EnrichmentStore, EnrichmentStoreService>()(
  "@comp/api/enrichment/EnrichmentStore",
) {
  /** The ledger and membership in Postgres, the answers in Redis. */
  static readonly layer = Layer.effect(
    EnrichmentStore,
    Effect.gen(function* () {
      return pgEnrichmentStore(yield* Postgres, yield* Kv);
    }),
  );
}
