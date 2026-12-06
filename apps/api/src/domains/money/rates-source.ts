/** Where today's exchange rates come from (ADR 0024): the public rates service in the app. */
import { Context, type Effect, Layer } from "effect";
import type { RatesUnavailable } from "./errors.ts";
import { fetchRates } from "./rates-source-adapter.ts";

export interface RatesSourceService {
  /** The rates service's answer to `url`, undecoded. */
  readonly fetch: (url: URL) => Effect.Effect<unknown, RatesUnavailable>;
}

export class RatesSource extends Context.Service<RatesSource, RatesSourceService>()(
  "@comp/api/money/RatesSource",
) {
  static readonly layer = Layer.succeed(RatesSource, { fetch: fetchRates });
}
