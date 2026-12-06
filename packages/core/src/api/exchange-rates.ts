import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { RecordErrors, TxId } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

/**
 * A workspace's own rate: one `currency` is `rate` units of the reporting currency. It wins over
 * the fetched rate, and open deals in that currency are converted again.
 */
export class ExchangeRatesApi extends HttpApiGroup.make("exchangeRates")
  .add(
    HttpApiEndpoint.put("setManual", "/manual/:currency", {
      params: { currency: Schema.String },
      payload: Schema.Struct({ rate: Schema.String }),
      success: TxId,
      error: RecordErrors,
    }),
    /** Goes back to the fetched rate. */
    HttpApiEndpoint.delete("clearManual", "/manual/:currency", {
      params: { currency: Schema.String },
      success: TxId,
      error: RecordErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/exchange-rates") {}
