/**
 * Failures of the API's own infrastructure (ADR 0062). A store adapter turns each rejected
 * Promise into a `StoreError`; a service method turns it into a logged defect (a 500) with
 * `dieOnStoreError`, unless its endpoint declares a failure the client can act on.
 */
import { Effect, Schema } from "effect";

export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

/** One store call: the Promise's rejection becomes a `StoreError` for `operation`. */
export const storeCall = <A>(operation: string, call: (signal: AbortSignal) => PromiseLike<A>) =>
  Effect.tryPromise({
    try: (signal) => call(signal),
    catch: (cause) => new StoreError({ operation, cause }),
  });

/**
 * One release step (closing a pool, queue or worker). A rejection is logged as a warning and
 * never fails the release, so the other finalizers of the scope still run.
 */
export const releaseCall = <A>(operation: string, call: () => PromiseLike<A>) =>
  Effect.tryPromise(call).pipe(Effect.ignore({ log: "Warn", message: `${operation} failed` }));

/** Logs a `StoreError` and makes it a defect, so the request ends in a 500. */
export const dieOnStoreError = <A, E, R>(
  self: Effect.Effect<A, E, R>,
): Effect.Effect<A, Exclude<E, StoreError>, R> =>
  // SAFETY: every `StoreError` becomes a defect below, so none is left in the error channel.
  self.pipe(
    Effect.catch((error) =>
      error instanceof StoreError
        ? Effect.logError(`store: ${error.operation} failed`, error.cause).pipe(
            Effect.andThen(Effect.die(error)),
          )
        : Effect.fail(error),
    ),
  ) as Effect.Effect<A, Exclude<E, StoreError>, R>;
