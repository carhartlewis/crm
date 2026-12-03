import { ListenerError } from "@comp/core/events/listener";
import { Effect } from "effect";

/**
 * A listener step as an Effect: a `ListenerError` keeps its code, and any other failure is a
 * `bug`, which backs off and fails after 8 attempts (spec 8.7).
 */
export const step = (label: string, fn: () => Promise<void>) =>
  Effect.tryPromise({
    try: fn,
    catch: (cause) =>
      cause instanceof ListenerError
        ? cause
        : new ListenerError({
            code: "bug",
            message: `${label}: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
  });

/** Each value once, in first-seen order. */
export const unique = <T>(values: readonly T[]) => [...new Set(values)];
