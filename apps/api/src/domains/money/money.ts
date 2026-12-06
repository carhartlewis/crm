import { Invalid, type NoActiveWorkspace, type NotFound } from "@comp/core/api";
import {
  currencyCode,
  type DealBase,
  dealBase,
  RatesBody,
  ratesFrom,
  rateField,
  ratesRequestUrl,
} from "@comp/core/money";
import { Context, DateTime, Effect, Layer, Option, Schedule, Schema } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { type Actor, notFound, type TxId, verifiedWorkspace } from "../records/record-writes.ts";
import { MoneyStore, type MoneyTx } from "./money-store.ts";
import { RatesSource } from "./rates-source.ts";

type Write<E = never> = Effect.Effect<TxId, NoActiveWorkspace | Invalid | E>;

export interface MoneyService {
  /** The active workspace's settings. */
  readonly settings: (
    actor: Actor,
  ) => Effect.Effect<{ reporting_currency: string }, NoActiveWorkspace | Invalid | NotFound>;
  /** Saves the reporting currency and converts the workspace's open deals into it. */
  readonly saveSettings: (actor: Actor, input: { reporting_currency: string }) => Write<NotFound>;
  /** One `currency` is `rate` units of the reporting currency, for this workspace only. */
  readonly setManualRate: (actor: Actor, currency: string, rate: string) => Write<NotFound>;
  readonly clearManualRate: (actor: Actor, currency: string) => Write<NotFound>;
  /** Fetches today's rates, stores them and converts every workspace's open deals again. */
  readonly refresh: () => Effect.Effect<void>;
}

const sameNumber = (left: string | null, right: string | null) =>
  left === right || (left !== null && right !== null && Number(left) === Number(right));

/** Whether a stored base matches a new one; the rate's day alone never rewrites a row. */
function sameBase(left: DealBase, right: DealBase) {
  return (
    left.baseCurrency === right.baseCurrency &&
    sameNumber(left.baseAmount, right.baseAmount) &&
    sameNumber(left.fxRate, right.fxRate)
  );
}

/** Converts the workspace's open deals at today's best rates; the count of rows changed. */
export const recomputeOpenDeals = Effect.fnUntraced(function* (tx: MoneyTx, workspaceId: string) {
  const [reporting, quotes, deals] = yield* Effect.all([
    tx.reportingCurrency(workspaceId),
    tx.rates(workspaceId),
    tx.openDeals(workspaceId),
  ]);

  const at = yield* DateTime.nowAsDate;

  const changed = deals.flatMap((deal) => {
    const base = dealBase(deal.amount, deal.currency, reporting, quotes, at);

    return sameBase(deal.base, base) ? [] : [{ id: deal.id, base }];
  });

  yield* tx.setDealBases(workspaceId, changed);

  return changed.length;
});

const decodeRates = Schema.decodeUnknownOption(RatesBody);

/** Today as `YYYY-MM-DD`, by the Effect clock. */
const today = Effect.map(DateTime.nowAsDate, (now) => now.toISOString().slice(0, 10));

const REFRESH_EVERY = "12 hours";

/** The first refresh waits until the API has started. */
const FIRST_REFRESH_AFTER = "10 seconds";

export class Money extends Context.Service<Money, MoneyService>()("@comp/api/money/Money") {
  /**
   * Fetches rates shortly after the API starts and every 12 hours after, for as long as the
   * layer lives.
   */
  static readonly layer = Layer.effect(
    Money,
    Effect.gen(function* () {
      const store = yield* MoneyStore;
      const source = yield* RatesSource;

      /** One membership-checked transaction; a failure of `apply` rolls it back. */
      const inWorkspace = <A, E>(
        actor: Actor,
        apply: (workspaceId: string, tx: MoneyTx) => Effect.Effect<A, E | Invalid>,
      ) =>
        store.transact((tx) =>
          Effect.flatMap(verifiedWorkspace(tx.isMember, actor), (workspaceId) =>
            apply(workspaceId, tx),
          ),
        );

      const refresh = Effect.fn("Money.refresh")(
        function* () {
          const body = yield* source.fetch(ratesRequestUrl());
          const rates = Option.match(decodeRates(body), { onNone: () => null, onSome: ratesFrom });

          if (!rates) {
            return yield* Effect.logWarning("money: the rates service sent no usable rates");
          }

          yield* store.saveFetched(rates);

          for (const workspaceId of yield* store.workspacesWithOpenDeals()) {
            yield* store.transact((tx) => recomputeOpenDeals(tx, workspaceId));
          }

          yield* Effect.logInfo(`money: stored ${rates.rates.size} rates for ${rates.asOf}`);
        },
        Effect.catchCause((cause) => Effect.logWarning("money: refreshing rates failed", cause)),
      );

      const settings = Effect.fn("Money.settings")(function* (actor: Actor) {
        const { result } = yield* inWorkspace(actor, (workspaceId, tx) =>
          tx.reportingCurrency(workspaceId),
        );

        return { reporting_currency: result };
      }, dieOnStoreError);

      const saveSettings = Effect.fn("Money.saveSettings")(function* (
        actor: Actor,
        input: { reporting_currency: string },
      ) {
        const code = currencyCode(input.reporting_currency);

        if (!code) return yield* new Invalid({ message: "Choose a currency" });

        const { txid } = yield* inWorkspace(actor, (workspaceId, tx) =>
          tx
            .setReportingCurrency(workspaceId, code)
            .pipe(Effect.andThen(recomputeOpenDeals(tx, workspaceId))),
        );

        return { txid };
      }, dieOnStoreError);

      const setManualRate = Effect.fn("Money.setManualRate")(function* (
        actor: Actor,
        currencyInput: string,
        rateInput: string,
      ) {
        const currency = currencyCode(currencyInput);

        if (!currency) return yield* notFound("Currency");

        const rate = rateField(rateInput);

        if (!rate.ok) return yield* new Invalid({ message: rate.message });

        const asOf = yield* today;

        const { txid } = yield* inWorkspace(
          actor,
          Effect.fnUntraced(function* (workspaceId: string, tx: MoneyTx) {
            const reporting = yield* tx.reportingCurrency(workspaceId);

            if (currency === reporting) {
              return yield* new Invalid({ message: "The reporting currency is always 1" });
            }

            yield* tx.setManualRate(workspaceId, {
              base: currency,
              quote: reporting,
              rate: rate.value,
              asOf,
            });
            yield* recomputeOpenDeals(tx, workspaceId);
          }),
        );

        return { txid };
      }, dieOnStoreError);

      const clearManualRate = Effect.fn("Money.clearManualRate")(function* (
        actor: Actor,
        currencyInput: string,
      ) {
        const currency = currencyCode(currencyInput);

        if (!currency) return yield* notFound("Currency");

        const { txid } = yield* inWorkspace(
          actor,
          Effect.fnUntraced(function* (workspaceId: string, tx: MoneyTx) {
            const reporting = yield* tx.reportingCurrency(workspaceId);

            if (!(yield* tx.clearManualRate(workspaceId, currency, reporting))) {
              return yield* notFound("Manual rate");
            }

            yield* recomputeOpenDeals(tx, workspaceId);
          }),
        );

        return { txid };
      }, dieOnStoreError);

      yield* Effect.sleep(FIRST_REFRESH_AFTER).pipe(
        Effect.andThen(refresh().pipe(Effect.repeat(Schedule.spaced(REFRESH_EVERY)))),
        Effect.forkScoped,
      );

      return Money.of({ settings, saveSettings, setManualRate, clearManualRate, refresh });
    }),
  );
}
