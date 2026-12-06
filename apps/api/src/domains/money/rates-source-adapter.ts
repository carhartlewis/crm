/** The `fetch` adapter of `RatesSource` (ADR 0062). */
import { Effect } from "effect";
import { RatesUnavailable } from "./errors.ts";

const RATES_TIMEOUT_MS = 8000;

/** The rates service's JSON body for `url`; a refused call or an error status fails. */
export const fetchRates = (url: URL) =>
  Effect.tryPromise({
    try: async (signal) => {
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(RATES_TIMEOUT_MS)]),
      });

      if (!response.ok) throw new Error(`rates service answered ${response.status}`);

      const json: unknown = await response.json();

      return json;
    },
    catch: (cause) => new RatesUnavailable({ cause }),
  });
