/**
 * The port for reporting currencies, exchange rates and deals' base amounts (ADR 0024, ADR
 * 0062). `money-store-pg.ts` is the Postgres adapter and `money-store-memory.ts` the in-memory
 * one for tests.
 */
import type { DealBase, FetchedRates, RateQuote } from "@comp/core/money";
import { Context, Effect, Layer } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { Postgres } from "../../platform/postgres.ts";
import { pgMoneyStore } from "./money-store-pg.ts";

/** An open deal's amount and what it stores in the reporting currency now. */
export interface DealAmount {
  readonly id: string;
  readonly amount: string | null;
  readonly currency: string;
  readonly base: DealBase;
}

type Call<A> = Effect.Effect<A, StoreError>;

/** Reads and writes for reporting currency and rates, inside one transaction. */
export interface MoneyTx {
  readonly isMember: (workspaceId: string, userId: string) => Call<boolean>;
  /** The workspace's reporting currency; USD until someone saves another. */
  readonly reportingCurrency: (workspaceId: string) => Call<string>;
  readonly setReportingCurrency: (workspaceId: string, currency: string) => Call<void>;
  /** Every fetched rate, plus the workspace's manual ones. */
  readonly rates: (workspaceId: string) => Call<RateQuote[]>;
  /** Sets the workspace's own rate for a pair (one row per pair), dated `asOf`. */
  readonly setManualRate: (
    workspaceId: string,
    rate: { base: string; quote: string; rate: string; asOf: string },
  ) => Call<void>;
  /** Removes the workspace's own rates between two currencies, in either direction. */
  readonly clearManualRate: (workspaceId: string, first: string, second: string) => Call<boolean>;
  /** The workspace's deals in an open stage. */
  readonly openDeals: (workspaceId: string) => Call<DealAmount[]>;
  /** Stores new bases for the workspace's deals, all in one statement. */
  readonly setDealBases: (
    workspaceId: string,
    bases: readonly { readonly id: string; readonly base: DealBase }[],
  ) => Call<void>;
}

export interface MoneyStoreService {
  /** Runs the effect `fn` makes in one transaction; a failure rolls it back. */
  readonly transact: <A, E, R>(
    fn: (tx: MoneyTx) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<{ readonly result: A; readonly txid: number }, E | StoreError, R>;
  /** What converting a deal needs, read outside any transaction. */
  readonly quotesFor: (workspaceId: string) => Call<{ reporting: string; quotes: RateQuote[] }>;
  /** Stores one day of fetched rates (replacing that day's) and drops fetched days past 30. */
  readonly saveFetched: (rates: FetchedRates) => Call<void>;
  /** Workspaces with at least one open deal that has an amount. */
  readonly workspacesWithOpenDeals: () => Call<string[]>;
}

export class MoneyStore extends Context.Service<MoneyStore, MoneyStoreService>()(
  "@comp/api/money/MoneyStore",
) {
  /** The Postgres adapter, on the shared pool. */
  static readonly layer = Layer.effect(
    MoneyStore,
    Effect.gen(function* () {
      return pgMoneyStore(yield* Postgres);
    }),
  );
}
