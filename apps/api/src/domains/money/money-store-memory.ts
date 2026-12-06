/** In-memory `MoneyStore` for tests (ADR 0062). */
import { type DealBase, NO_BASE, type RateQuote } from "@comp/core/money";
import { isOpenStage, REPORTING_CURRENCY } from "@comp/core/records";
import { Effect, Semaphore } from "effect";
import type { DealAmount, MoneyStoreService, MoneyTx } from "./money-store.ts";

export interface MemoryRate extends RateQuote {
  readonly workspaceId: string | null;
}

export interface MemoryDeal {
  readonly workspaceId: string;
  readonly amount: string | null;
  readonly currency: string;
  readonly stage: string;
  readonly base: DealBase;
}

interface State {
  settings: Map<string, string>;
  rates: MemoryRate[];
  deals: Map<string, MemoryDeal>;
}

const copy = (state: State): State => ({
  settings: new Map(state.settings),
  rates: [...state.rates],
  deals: new Map(state.deals),
});

const visible = (rates: readonly MemoryRate[], workspaceId: string) =>
  rates.filter((rate) => rate.workspaceId === null || rate.workspaceId === workspaceId);

/**
 * In-memory `MoneyStore` for tests: members are `workspaceId:userId` pairs, txids count up, and a
 * transaction whose effect fails leaves everything unchanged.
 */
export function createMemoryMoneyStore(members: Iterable<string>) {
  const memberships = new Set(members);
  const permit = Semaphore.makeUnsafe(1);
  let state: State = { settings: new Map(), rates: [], deals: new Map() };
  let txid = 2000;
  /** The number of deals in each `setDealBases` call, in order. */
  const baseWrites: number[] = [];

  const txOf = (draft: State): MoneyTx => ({
    isMember: (workspaceId, userId) =>
      Effect.sync(() => memberships.has(`${workspaceId}:${userId}`)),
    reportingCurrency: (workspaceId) =>
      Effect.sync(() => draft.settings.get(workspaceId) ?? REPORTING_CURRENCY),
    setReportingCurrency: (workspaceId, currency) =>
      Effect.sync(() => {
        draft.settings.set(workspaceId, currency);
      }),
    rates: (workspaceId) => Effect.sync(() => visible(draft.rates, workspaceId)),
    setManualRate: (workspaceId, rate) =>
      Effect.sync(() => {
        const samePair = (row: MemoryRate) =>
          row.source === "manual" && row.base === rate.base && row.quote === rate.quote;

        draft.rates = [
          ...draft.rates.filter((row) => !(samePair(row) && row.workspaceId === workspaceId)),
          { ...rate, source: "manual", workspaceId },
        ];
      }),
    clearManualRate: (workspaceId, first, second) =>
      Effect.sync(() => {
        const before = draft.rates.length;

        draft.rates = draft.rates.filter(
          (row) =>
            !(
              row.workspaceId === workspaceId &&
              row.source === "manual" &&
              ((row.base === first && row.quote === second) ||
                (row.base === second && row.quote === first))
            ),
        );

        return draft.rates.length < before;
      }),
    openDeals: (workspaceId) =>
      Effect.sync(() =>
        [...draft.deals].flatMap(([id, deal]): DealAmount[] =>
          deal.workspaceId === workspaceId && isOpenStage(deal.stage)
            ? [{ id, amount: deal.amount, currency: deal.currency, base: deal.base }]
            : [],
        ),
      ),
    setDealBases: (workspaceId, bases) =>
      Effect.sync(() => {
        // Like the Postgres store: nothing to change sends no statement.
        if (bases.length === 0) return;

        baseWrites.push(bases.length);

        for (const { id, base } of bases) {
          const deal = draft.deals.get(id);

          if (deal?.workspaceId === workspaceId) draft.deals.set(id, { ...deal, base });
        }
      }),
  });

  const store: MoneyStoreService = {
    transact: (fn) =>
      permit.withPermits(1)(
        Effect.gen(function* () {
          const draft = copy(state);
          const result = yield* fn(txOf(draft));

          state = draft;
          txid += 1;

          return { result, txid };
        }),
      ),
    quotesFor: (workspaceId) =>
      Effect.sync(() => ({
        reporting: state.settings.get(workspaceId) ?? REPORTING_CURRENCY,
        quotes: visible(state.rates, workspaceId),
      })),
    saveFetched: (fetched) =>
      Effect.sync(() => {
        const kept = state.rates.filter(
          (row) =>
            !(row.source === "fetched" && row.asOf === fetched.asOf && row.base === fetched.base),
        );

        state = {
          ...state,
          rates: [
            ...kept,
            ...[...fetched.rates].map(([quote, rate]) => ({
              base: fetched.base,
              quote,
              rate: String(rate),
              asOf: fetched.asOf,
              source: "fetched",
              workspaceId: null,
            })),
          ],
        };
      }),
    workspacesWithOpenDeals: () =>
      Effect.sync(() => [
        ...new Set(
          [...state.deals.values()].flatMap((deal) =>
            deal.amount !== null && isOpenStage(deal.stage) ? [deal.workspaceId] : [],
          ),
        ),
      ]),
  };

  return {
    store,
    rates: () => state.rates,
    deal: (id: string) => state.deals.get(id),
    baseWrites: () => [...baseWrites],
    addDeal: (id: string, deal: Omit<MemoryDeal, "base"> & { base?: DealBase }) => {
      state.deals.set(id, { base: NO_BASE, ...deal });
    },
    addRate: (rate: MemoryRate) => {
      state.rates.push(rate);
    },
  };
}
