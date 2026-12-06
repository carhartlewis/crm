import { ListenerError } from "@comp/core/events/listener";
import { Effect } from "effect";
import { StoreError } from "../../../platform/failures.ts";

/** What a failure says: a store call's cause, else the failure itself. */
const innerOf = (cause: unknown) => (cause instanceof StoreError ? cause.cause : cause);

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/**
 * A failure as a listener reports it: a `ListenerError` (also one a store call carries, such as
 * `ctx.emit` refusing an undeclared type) keeps its code, and anything else is `code` with the
 * label and the failure's message (the message alone without a label).
 */
export const listenerFailure = (
  label: string,
  cause: unknown,
  code: ListenerError["code"] = "bug",
) => {
  const inner = innerOf(cause);

  return inner instanceof ListenerError
    ? inner
    : new ListenerError({
        code,
        message: label ? `${label}: ${messageOf(inner)}` : messageOf(inner),
      });
};

/**
 * A listener step: a `ListenerError` keeps its code, and any other failure or defect is a `bug`,
 * which backs off and fails after 8 attempts (spec 8.7).
 */
export const step = <A, E>(
  label: string,
  effect: Effect.Effect<A, E>,
): Effect.Effect<void, ListenerError> =>
  effect.pipe(
    Effect.asVoid,
    Effect.catch((failure) => Effect.fail(listenerFailure(label, failure))),
    Effect.catchDefect((defect) => Effect.fail(listenerFailure(label, defect))),
  );

/**
 * A `prepare` step: like `step`, but what fails outside the transaction (Jev, the gateway,
 * storage, a read) is `upstream`, which backs off and retries.
 */
export const prepareStep = <A, E>(label: string, effect: Effect.Effect<A, E>) =>
  effect.pipe(
    Effect.catch((failure) => Effect.fail(listenerFailure(label, failure, "upstream"))),
    Effect.catchDefect((defect) => Effect.fail(listenerFailure(label, defect, "upstream"))),
  );

/** Each value once, in first-seen order. */
export const unique = <T>(values: readonly T[]) => [...new Set(values)];
