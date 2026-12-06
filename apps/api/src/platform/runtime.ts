/**
 * Runs effects for code that a Promise library calls: better-auth hooks, BullMQ processors, Bun
 * WebSocket handlers, eve tools and raw `HttpRouter` handlers (ADR 0062). The owning layer makes
 * the runner, so each effect keeps the layer's context (the app's logger, tracer and config), and
 * closing the layer's scope interrupts every effect still running.
 */
import { Cause, Effect, FiberSet, type Scope } from "effect";

export interface Runner {
  /** Runs `effect` and settles with its value; a failure rejects with the failure or defect. */
  readonly run: <A, E>(effect: Effect.Effect<A, E>) => Promise<A>;
  /** Starts `effect` in the background; a failure is logged as a warning under `label`. */
  readonly fork: <A, E>(label: string, effect: Effect.Effect<A, E>) => void;
}

/** A runner bound to the calling layer's context and scope. */
export const makeRunner: () => Effect.Effect<Runner, never, Scope.Scope> = Effect.fnUntraced(
  function* () {
    const run = yield* FiberSet.makeRuntimePromise();
    const start = yield* FiberSet.makeRuntime();

    return {
      run: (effect) => run(effect),
      fork: (label, effect) => {
        start(
          effect.pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logWarning(label, cause),
            ),
          ),
        );
      },
    };
  },
);
