import { Clock, Effect } from "effect";
import type { StoreError } from "../../../platform/failures.ts";
import { Kv } from "../../../platform/kv.ts";
import type { WorkflowStore } from "../workflow-store.ts";
import type { BrowserCapture } from "./browser-capture.ts";
import { effectKv } from "./kv-adapter.ts";
import { EngineSettings, type EngineJobs, type StepAccess } from "./ports.ts";
import type { AgentSessions } from "./sessions.ts";
import type { WorkflowSlots } from "./slots.ts";
import type { StepRunner } from "./step-client.ts";

/** What the engine's parts read from their context; `EngineCore.layer` provides it once. */
export type EngineDeps =
  | WorkflowStore
  | WorkflowSlots
  | Kv
  | EngineJobs
  | StepRunner
  | AgentSessions
  | StepAccess
  | BrowserCapture;

/** What an engine part returns when its result needs a declared type. */
export type EngineCall<A> = Effect.fn.Return<A, StoreError, EngineDeps>;

/** The engine's Redis marks. */
export const engineKv = Effect.gen(function* () {
  return effectKv(yield* Kv);
});

/** The current time as a `Date`. */
export const nowDate = Effect.map(Clock.currentTimeMillis, (ms) => new Date(ms));

/**
 * Logs any failure or defect of `self` under `label` and runs `fallback` instead, as the engine's
 * `try`/`catch` blocks did; an interrupt still ends the fiber.
 */
export const recover =
  <B, E2, R2>(label: string, fallback: Effect.Effect<B, E2, R2>) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A | B, E2, R | R2> =>
    self.pipe(
      Effect.catch((error) => Effect.logWarning(label, error).pipe(Effect.andThen(fallback))),
      Effect.catchDefect((defect) =>
        Effect.logWarning(label, defect).pipe(Effect.andThen(fallback)),
      ),
    );

/** Tries `attempt` up to three times while it reports that nothing ran (spec 5.1). */
export const withInfraRetries = Effect.fnUntraced(function* <A, E, R>(
  attempt: Effect.Effect<A, E, R>,
  nothingRan: (result: A) => boolean,
) {
  const { retryWaitsMs } = yield* EngineSettings;
  let result = yield* attempt;

  for (const wait of retryWaitsMs) {
    if (!nothingRan(result)) return result;

    yield* Effect.sleep(wait);
    result = yield* attempt;
  }

  return result;
});
