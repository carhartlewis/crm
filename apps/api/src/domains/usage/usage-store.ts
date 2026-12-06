/**
 * The port for the `usage_event` ledger's reports (ADR 0027, ADR 0062). `usage-store-pg.ts` is
 * the Postgres adapter and `usage-store-memory.ts` the in-memory one for tests.
 */
import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { Postgres } from "../../platform/postgres.ts";
import { pgUsageStore } from "./usage-store-pg.ts";

/** One ledger row as the export lists it. */
export interface UsageExportRow {
  readonly createdAt: Date;
  readonly member: string;
  readonly origin: string;
  readonly contract: string;
  readonly outcome: string;
  readonly recordKind: string | null;
  readonly recordId: string | null;
  readonly priceMicro: number;
  readonly costMicro: number;
}

/** Calls grouped by a day, member, origin or job. */
export interface Grouped {
  readonly key: string;
  readonly label: string | null;
  readonly calls: number;
  readonly price: number;
  readonly cost: number;
}

export interface UsageRange {
  readonly start: Date;
  readonly end: Date;
}

type Call<A> = Effect.Effect<A, StoreError>;

export interface UsageStoreService {
  /** The member's role in the workspace (`owner`, `admin`, `member`); null when not a member. */
  readonly role: (workspaceId: string, userId: string) => Call<string | null>;
  readonly markupBps: (workspaceId: string) => Call<number>;
  readonly grouped: (
    workspaceId: string,
    range: UsageRange,
    by: "day" | "member" | "origin" | "job",
  ) => Call<readonly Grouped[]>;
  readonly rows: (workspaceId: string, range: UsageRange) => Call<readonly UsageExportRow[]>;
  readonly record: (
    workspaceId: string,
    recordId: string,
  ) => Call<{ calls: number; price: number }>;
}

export class UsageStore extends Context.Service<UsageStore, UsageStoreService>()(
  "@comp/api/usage/UsageStore",
) {
  /** The Postgres adapter, on the shared pool. */
  static readonly layer = Layer.effect(
    UsageStore,
    Effect.gen(function* () {
      return pgUsageStore(yield* Postgres);
    }),
  );
}
