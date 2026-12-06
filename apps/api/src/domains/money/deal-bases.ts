/** What a deal stores in the reporting currency when its amount or currency is written. */
import { type DealBase, dealBase } from "@comp/core/money";
import { Context, DateTime, Effect, Layer } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { MoneyStore } from "./money-store.ts";

export interface DealBasesService {
  /** `amount` in `currency`, converted at the workspace's best rate today. */
  readonly lookup: (
    workspaceId: string,
    amount: string | null,
    currency: string,
  ) => Effect.Effect<DealBase>;
}

export class DealBases extends Context.Service<DealBases, DealBasesService>()(
  "@comp/api/money/DealBases",
) {
  static readonly layer = Layer.effect(
    DealBases,
    Effect.gen(function* () {
      const store = yield* MoneyStore;

      const lookup = Effect.fn("DealBases.lookup")(function* (
        workspaceId: string,
        amount: string | null,
        currency: string,
      ) {
        const { reporting, quotes } = yield* store.quotesFor(workspaceId);

        return dealBase(amount, currency, reporting, quotes, yield* DateTime.nowAsDate);
      }, dieOnStoreError);

      return DealBases.of({ lookup });
    }),
  );
}
