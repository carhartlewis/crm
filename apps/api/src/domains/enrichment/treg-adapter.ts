/**
 * treg, the enrichment provider (ADR 0027), as one named effect per call. The client is null when
 * the API has no treg token; the Enrichment service and its tools are then not offered.
 */
import {
  createTreg,
  type EnrichmentContract,
  type Treg,
  type TregAnswer,
  TregError,
  type TregRequest,
} from "@comp/core/enrichment";
import { Context, Effect, Layer, Option, Redacted } from "effect";
import { AppConfig } from "../../config.ts";

export interface TregClientService {
  readonly call: <C extends EnrichmentContract>(
    request: TregRequest<C>,
  ) => Effect.Effect<TregAnswer<C>, TregError>;
}

/** A treg client's calls as effects; a rejection that isn't treg's own is `upstream`. */
export function tregClient(treg: Treg): TregClientService {
  return {
    call: (request) =>
      Effect.tryPromise({
        try: () => treg.call(request),
        catch: (cause) =>
          cause instanceof TregError
            ? cause
            : new TregError({ reason: "upstream", message: "treg could not be reached" }),
      }),
  };
}

export class TregClient extends Context.Service<TregClient, TregClientService | null>()(
  "@comp/api/enrichment/TregClient",
) {
  static readonly layer = Layer.effect(
    TregClient,
    Effect.gen(function* () {
      const config = yield* AppConfig;

      // An empty token (a blank line copied from .env.example) means "not set".
      const token = Option.filter(config.tregToken, (value) => Redacted.value(value) !== "");

      return Option.match(token, {
        onNone: () => null,
        onSome: (value) =>
          tregClient(createTreg({ token: Redacted.value(value), url: config.tregUrl })),
      });
    }),
  );
}
