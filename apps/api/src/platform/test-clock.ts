/** Test support: a `TestClock` that starts at a given instant (ADR 0062). */
import { Layer } from "effect";
import { TestClock } from "effect/testing";

/** A test clock that reads `at` until a test moves it; also exposed to the test's effects. */
export const clockAt = (at: Date) =>
  Layer.effectDiscard(TestClock.setTime(at.getTime())).pipe(Layer.provideMerge(TestClock.layer()));
