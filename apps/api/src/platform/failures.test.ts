import { describe, expect, test } from "bun:test";
import { Cause, Effect, Exit, Logger, Schema } from "effect";
import { dieOnStoreError, releaseCall, StoreError, storeCall } from "./failures.ts";

class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}

describe("store failures", () => {
  test("a rejected store call is a StoreError naming its operation", async () => {
    const exit = await Effect.runPromiseExit(
      storeCall("things.read", () => Promise.reject(new Error("down"))),
    );

    expect(Exit.isFailure(exit)).toBe(true);
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBeInstanceOf(StoreError);
  });

  test("dieOnStoreError makes a StoreError a defect and keeps other failures", async () => {
    const storeFailure = await Effect.runPromiseExit(
      dieOnStoreError(storeCall("things.read", () => Promise.reject(new Error("down")))),
    );

    expect(Exit.isFailure(storeFailure) && Cause.hasDies(storeFailure.cause)).toBe(true);

    const refused = await Effect.runPromiseExit(dieOnStoreError(Effect.fail(new Refused())));

    expect(Exit.isFailure(refused) && Cause.hasFails(refused.cause)).toBe(true);
  });

  test("a release that rejects is logged as a warning and the scope still closes", async () => {
    const logs: string[] = [];
    const released: string[] = [];

    const exit = await Effect.gen(function* () {
      yield* Effect.acquireRelease(Effect.void, () => Effect.sync(() => released.push("pool")));
      yield* Effect.acquireRelease(Effect.void, () =>
        releaseCall("queue.close", () => Promise.reject(new Error("redis gone"))),
      );
      yield* Effect.acquireRelease(Effect.void, () =>
        releaseCall("worker.close", () => {
          throw new Error("closed twice");
        }),
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Logger.layer([
          Logger.make(({ logLevel, message }) => logs.push(`${logLevel} ${[message].flat()[0]}`)),
        ]),
      ),
      Effect.runPromiseExit,
    );

    expect(Exit.isSuccess(exit)).toBe(true);
    expect(released).toEqual(["pool"]);
    expect(logs).toEqual(["Warn worker.close failed", "Warn queue.close failed"]);
  });

  test("a release that resolves logs nothing", async () => {
    const logs: unknown[] = [];

    await releaseCall("pool.end", () => Promise.resolve()).pipe(
      Effect.provide(Logger.layer([Logger.make(({ message }) => logs.push(message))])),
      Effect.runPromise,
    );

    expect(logs).toEqual([]);
  });
});
