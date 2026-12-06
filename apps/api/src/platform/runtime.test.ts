import { describe, expect, test } from "bun:test";
import { Deferred, Effect, Exit, Scope } from "effect";
import { makeRunner } from "./runtime.ts";

describe("makeRunner", () => {
  test("runs an effect to its value and rejects with its failure", async () => {
    const result = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runner = yield* makeRunner();

          return yield* Effect.promise(async () => ({
            value: await runner.run(Effect.succeed(42)),
            failure: await runner.run(Effect.fail("nope")).then(
              () => "resolved",
              () => "rejected",
            ),
          }));
        }),
      ),
    );

    expect(result.value).toBe(42);
    expect(result.failure).toBe("rejected");
  });

  test("closing the owner's scope interrupts forked work", async () => {
    const interrupted = await Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        const runner = yield* makeRunner().pipe(Scope.provide(scope));
        const started = yield* Deferred.make<void>();
        const stopped = yield* Deferred.make<boolean>();

        runner.fork(
          "work",
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() => Deferred.succeed(stopped, true)),
          ),
        );

        yield* Deferred.await(started);
        yield* Scope.close(scope, Exit.void);

        return yield* Deferred.await(stopped);
      }),
    );

    expect(interrupted).toBe(true);
  });
});
