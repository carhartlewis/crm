import { describe, expect, test } from "bun:test";
import type { Db } from "@comp/core/db";
import { Cause, Context, Deferred, Effect, Exit, Fiber, Option, Schema } from "effect";
import type { Pool } from "pg";
import { StoreError, storeCall } from "./failures.ts";
import { type DbTx, inTransaction, pgTransact, transact } from "./txid.ts";

class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}

/** A value the caller sets for itself, with a default it must not fall back to. */
const Tenant = Context.Reference<string>("test/txid/Tenant", { defaultValue: () => "none" });

/** A service the caller provides. */
class Clerk extends Context.Service<Clerk, { readonly name: string }>()("test/txid/Clerk") {}

/** The failure an exit ended with, or `null` on success. */
const failureOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) ? Option.getOrNull(Cause.findErrorOption(exit.cause)) : null;

/** A pool with one client that logs its statements; `txid` answers `pg_current_xact_id()`. */
function fakePool() {
  const statements: string[] = [];
  const released: (boolean | Error | undefined)[] = [];

  const client = {
    query: async (text: string) => {
      statements.push(text);

      return { rows: text.includes("pg_current_xact_id") ? [{ txid: "41" }] : [], rowCount: 0 };
    },
    release: (error?: boolean | Error) => {
      released.push(error);
    },
  };

  const pool: Pick<Pool, "connect"> = {
    // SAFETY: the code under test calls only `query` and `release`, which the fake answers.
    connect: async () => client as never,
  };

  return { pool, statements, released };
}

/**
 * A Prisma client whose transaction runs its callback and records how it ended. `commit` makes
 * the commit itself fail; `reads` counts the txid reads.
 */
function fakeDb(options: { readonly commit?: Error } = {}) {
  const outcomes: string[] = [];
  let reads = 0;

  const tx = {
    raw: { sql: () => ({ returnsRow: () => ({ build: () => "txid" }) }) },
    query: async () => {
      reads += 1;

      return [{ txid: "42" }];
    },
  };

  const db: Pick<Db, "transaction"> = {
    transaction: async (callback) => {
      try {
        // SAFETY: `transactWithTxid` reads the txid through `raw.sql` and `query` only.
        const result = await callback(tx as never);

        if (options.commit) throw options.commit;

        outcomes.push("commit");

        return result;
      } catch (error) {
        outcomes.push("rollback");

        throw error;
      }
    },
  };

  return { db, outcomes, reads: () => reads };
}

describe("pgTransact", () => {
  test("commits the effect's work with its txid and releases the client", async () => {
    const { pool, statements, released } = fakePool();

    const written = await Effect.runPromise(
      pgTransact(pool, "things.write", (client) =>
        storeCall("things.insert", () => client.query("INSERT 1")).pipe(Effect.as("done")),
      ),
    );

    expect(written).toEqual({ result: "done", txid: 41 });
    expect(statements).toEqual([
      "BEGIN",
      "INSERT 1",
      "SELECT pg_current_xact_id()::xid::text AS txid",
      "COMMIT",
    ]);
    expect(released).toEqual([undefined]);
  });

  test("a failed effect rolls back and keeps its own failure", async () => {
    const { pool, statements, released } = fakePool();

    const exit = await Effect.runPromiseExit(
      pgTransact(pool, "things.write", () => Effect.fail(new Refused())),
    );

    expect(failureOf(exit)).toBeInstanceOf(Refused);
    expect(statements).toEqual(["BEGIN", "ROLLBACK"]);
    expect(released).toEqual([undefined]);
  });

  test("an interrupted caller rolls back before it ends", async () => {
    const { pool, statements, released } = fakePool();

    await Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();

        const fiber = yield* Effect.forkChild(
          pgTransact(pool, "things.write", () =>
            Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
          ),
        );

        yield* Deferred.await(started);
        yield* Fiber.interrupt(fiber);
      }),
    );

    expect(statements).toEqual(["BEGIN", "ROLLBACK"]);
    expect(released).toEqual([undefined]);
  });

  test("a failed BEGIN is a StoreError for the operation", async () => {
    const pool: Pick<Pool, "connect"> = {
      // SAFETY: the code under test calls only `query` and `release`.
      connect: async () =>
        ({
          query: async (text: string) => {
            if (text === "BEGIN") throw new Error("down");
          },
          release: () => undefined,
        }) as never,
    };

    const exit = await Effect.runPromiseExit(
      pgTransact(pool, "things.write", () => Effect.succeed("done")),
    );

    expect(failureOf(exit)).toMatchObject({ _tag: "StoreError", operation: "things.write" });
  });
});

/** A Prisma bridge, with the txid or without it (`null`). */
type Bridge = <A, E, R>(
  db: Pick<Db, "transaction">,
  operation: string,
  fn: (tx: DbTx) => Effect.Effect<A, E, R>,
) => Effect.Effect<{ readonly result: A; readonly txid: number | null }, E | StoreError, R>;

const bridges: readonly (readonly [string, Bridge])[] = [
  ["transact", transact],
  [
    "inTransaction",
    (db, operation, fn) =>
      Effect.map(inTransaction(db, operation, fn), (result) => ({ result, txid: null })),
  ],
];

describe.each(bridges)("%s", (_name, run) => {
  test("keeps the caller's context inside the transaction", async () => {
    const { db } = fakeDb();

    const written = await Effect.runPromise(
      run(db, "things.write", () =>
        Effect.gen(function* () {
          return `${yield* Tenant}/${(yield* Clerk).name}`;
        }),
      ).pipe(Effect.provideService(Tenant, "acme"), Effect.provideService(Clerk, { name: "ada" })),
    );

    expect(written.result).toBe("acme/ada");
  });

  test("a typed failure rolls back and comes out with its own type, not a StoreError", async () => {
    const { db, outcomes } = fakeDb();

    const exit = await Effect.runPromiseExit(
      run(db, "things.write", () => Effect.fail(new Refused())),
    );

    expect(failureOf(exit)).toBeInstanceOf(Refused);
    expect(outcomes).toEqual(["rollback"]);
  });

  test("a defect rolls back and stays a defect", async () => {
    const { db, outcomes } = fakeDb();
    const boom = new Error("boom");

    const exit = await Effect.runPromiseExit(run(db, "things.write", () => Effect.die(boom)));

    expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true);
    expect(failureOf(exit)).toBeNull();
    expect(Exit.isFailure(exit) && Cause.squash(exit.cause)).toBe(boom);
    expect(outcomes).toEqual(["rollback"]);
  });

  test("an interrupted caller rolls back before it ends", async () => {
    const { db, outcomes } = fakeDb();

    const exit = await Effect.runPromise(
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();

        const fiber = yield* Effect.forkChild(
          run(db, "things.write", () =>
            Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
          ),
        );

        yield* Deferred.await(started);

        return yield* Fiber.interrupt(fiber).pipe(Effect.andThen(Fiber.await(fiber)));
      }),
    );

    expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
    expect(outcomes).toEqual(["rollback"]);
  });

  test("a failed begin is a StoreError for the operation", async () => {
    const db: Pick<Db, "transaction"> = {
      transaction: () => Promise.reject(new Error("down")),
    };

    const exit = await Effect.runPromiseExit(run(db, "things.write", () => Effect.succeed("done")));

    expect(failureOf(exit)).toBeInstanceOf(StoreError);
    expect(failureOf(exit)).toMatchObject({ operation: "things.write" });
  });

  test("a failed commit is a StoreError for the operation", async () => {
    const { db } = fakeDb({ commit: new Error("commit failed") });

    const exit = await Effect.runPromiseExit(run(db, "things.write", () => Effect.succeed("done")));

    expect(failureOf(exit)).toMatchObject({ _tag: "StoreError", operation: "things.write" });
  });
});

describe("transact", () => {
  test("commits the effect's result with the transaction's txid", async () => {
    const { db, outcomes } = fakeDb();

    const written = await Effect.runPromise(
      transact(db, "things.write", () => Effect.succeed("done")),
    );

    expect(written).toEqual({ result: "done", txid: 42 });
    expect(outcomes).toEqual(["commit"]);
  });
});

describe("inTransaction", () => {
  test("commits the effect's result without reading a txid", async () => {
    const { db, outcomes, reads } = fakeDb();

    const result = await Effect.runPromise(
      inTransaction(db, "things.write", () => Effect.succeed("done")),
    );

    expect(result).toBe("done");
    expect(outcomes).toEqual(["commit"]);
    expect(reads()).toBe(0);
  });
});
