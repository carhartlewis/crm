import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { RecordErrors } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

const UsageLine = Schema.Struct({
  key: Schema.String,
  label: Schema.String,
  calls: Schema.Number,
  priceMicro: Schema.Number,
  /** What the calls cost us; admins only, otherwise null. */
  costMicro: Schema.NullOr(Schema.Number),
});

/**
 * A workspace's paid calls in one month (ADR 0027): totals, then by day, by member, by what ran
 * them (chats, research on new records, record actions) and by job. Prices in micro-USD.
 */
export const UsageSummary = Schema.Struct({
  month: Schema.String,
  /** The month it is now (UTC), for the month picker. */
  currentMonth: Schema.String,
  calls: Schema.Number,
  priceMicro: Schema.Number,
  costMicro: Schema.NullOr(Schema.Number),
  markupBps: Schema.Number,
  days: Schema.Array(Schema.Struct({ day: Schema.String, priceMicro: Schema.Number })),
  members: Schema.Array(UsageLine),
  origins: Schema.Array(UsageLine),
  jobs: Schema.Array(UsageLine),
});

/** What research and actions on one record have cost, for its Agent tab. */
export const RecordUsage = Schema.Struct({ calls: Schema.Number, priceMicro: Schema.Number });

export class UsageApi extends HttpApiGroup.make("usage")
  .add(
    HttpApiEndpoint.get("summary", "/", {
      query: { month: Schema.optional(Schema.String) },
      success: UsageSummary,
      error: RecordErrors,
    }),
    HttpApiEndpoint.get("record", "/records/:id", {
      params: { id: Schema.String },
      success: RecordUsage,
      error: RecordErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/usage") {}

/**
 * The month's paid calls as CSV, one row per call: the billing hand-off (a raw route in
 * apps/api). `?month=YYYY-MM`; admins also get the cost column.
 */
export const USAGE_EXPORT_PATH = "/api/usage/export";
