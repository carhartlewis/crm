import type { Db } from "@comp/core/db";
import { Deferred, Effect, Exit, Fiber } from "effect";
import type { Pool, PoolClient } from "pg";
import { type StoreError, storeCall } from "./failures.ts";

/** One Prisma 8 transaction, as its callback receives it. */
export type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** A write's result and the Postgres transaction it committed in. */
export interface Written<A> {
  readonly result: A;
  readonly txid: number;
}

const TXID_SQL = "SELECT pg_current_xact_id()::xid::text AS txid";

/** `pg_current_xact_id()` as a number; throws when Postgres sent something else. */
const toTxid = (text: string | undefined) => {
  const txid = Number(text);

  if (!Number.isSafeInteger(txid)) throw new Error(`Unexpected transaction id: ${text}`);

  return txid;
};

/**
 * Runs `fn` in one transaction and reads `pg_current_xact_id()` inside it. Electric reports the
 * same txid when the change reaches a client, which is when the client drops its optimistic
 * copy (ADR 0012). Read outside the transaction, the id would never match.
 */
export function transactWithTxid<A>(
  db: Pick<Db, "transaction">,
  fn: (tx: DbTx) => Promise<A>,
): Promise<Written<A>> {
  return db.transaction(async (tx) => {
    const result = await fn(tx);

    const [row] = await tx.query(
      tx.raw.sql`SELECT pg_current_xact_id()::xid::text AS txid`
        .returnsRow({ txid: "pg/text@1" })
        .build(),
    );

    return { result, txid: toTxid(row?.txid) };
  });
}

/**
 * The same as `transactWithTxid` on a client of a raw `pg` pool: `BEGIN`, `fn`, the txid,
 * `COMMIT`; `ROLLBACK` when any of them throws. A failed rollback means a broken connection, so
 * the client goes back to the pool marked broken and the pool drops it.
 */
async function pgTransactionWithTxid(
  pool: Pick<Pool, "connect">,
  fn: (client: PoolClient) => Promise<void>,
): Promise<number> {
  const client = await pool.connect();
  let txid: number;

  try {
    await client.query("BEGIN");
    await fn(client);

    const { rows } = await client.query<{ txid: string }>(TXID_SQL);

    txid = toTxid(rows[0]?.txid);

    await client.query("COMMIT");
  } catch (cause) {
    let broken: Error | boolean | undefined;

    try {
      await client.query("ROLLBACK");
    } catch (error) {
      broken = error instanceof Error ? error : true;
    }

    client.release(broken);

    throw cause;
  }

  client.release();

  return txid;
}

/** Thrown inside a transaction's callback only to roll it back. */
const rollback = Symbol("rollback");

/**
 * The one bridge from an effect to a Promise transaction that takes a callback (ADR 0062).
 * `open` starts the transaction and calls its body with the handle; the Promise runs in a child
 * fiber, which hands the handle over and waits for `use` to end. `use` runs here, on the caller's
 * fiber, so it keeps the caller's whole context. A success commits; a failure, defect or
 * interruption rolls back, and the caller waits for the rollback. `use`'s failure comes out
 * unchanged; a failure of the database itself (begin, commit) is a `StoreError` for `operation`.
 */
const bridge = <T, W, A, E, R>(
  operation: string,
  open: (body: (handle: T) => Promise<void>) => PromiseLike<W>,
  use: (handle: T) => Effect.Effect<A, E, R>,
): Effect.Effect<readonly [A, W], E | StoreError, R> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const opened = yield* Deferred.make<T, StoreError>();
      // `true` commits; `false` rolls back.
      const ended = Promise.withResolvers<boolean>();

      const transaction = yield* storeCall(operation, () =>
        open(async (handle) => {
          Deferred.doneUnsafe(opened, Exit.succeed(handle));

          if (!(await ended.promise)) throw rollback;
        }),
      ).pipe(
        Effect.tapError((error) => Deferred.fail(opened, error)),
        Effect.forkChild,
      );

      const used = yield* restore(Deferred.await(opened).pipe(Effect.flatMap(use))).pipe(
        Effect.exit,
      );

      ended.resolve(Exit.isSuccess(used));

      const committed = yield* Effect.exit(Fiber.join(transaction));

      if (Exit.isFailure(used)) return yield* Effect.failCause(used.cause);

      if (Exit.isFailure(committed)) return yield* Effect.failCause(committed.cause);

      return [used.value, committed.value] as const;
    }),
  );

/**
 * Runs the effect `fn` makes in one Prisma 8 transaction, with its txid (ADR 0012, 0062). The
 * effect keeps the caller's context. A success commits; a failure, defect or interruption rolls
 * back, and the effect's own failure comes out. A failure of the database is a `StoreError` for
 * `operation`.
 */
export const transact = <A, E, R>(
  db: Pick<Db, "transaction">,
  operation: string,
  fn: (tx: DbTx) => Effect.Effect<A, E, R>,
): Effect.Effect<Written<A>, E | StoreError, R> =>
  bridge(operation, (body) => transactWithTxid(db, body), fn).pipe(
    Effect.map(([result, { txid }]) => ({ result, txid })),
  );

/** `transact` for work that needs no txid (no client waits on it): no `pg_current_xact_id()`. */
export const inTransaction = <A, E, R>(
  db: Pick<Db, "transaction">,
  operation: string,
  fn: (tx: DbTx) => Effect.Effect<A, E, R>,
): Effect.Effect<A, E | StoreError, R> =>
  bridge(operation, (body) => db.transaction(body), fn).pipe(Effect.map(([result]) => result));

/**
 * `transact` on a client of a raw `pg` pool (ADR 0062): `BEGIN`, the effect, the txid, `COMMIT`;
 * `ROLLBACK` when the effect fails or is interrupted.
 */
export const pgTransact = <A, E, R>(
  pool: Pick<Pool, "connect">,
  operation: string,
  fn: (client: PoolClient) => Effect.Effect<A, E, R>,
): Effect.Effect<Written<A>, E | StoreError, R> =>
  bridge(operation, (body) => pgTransactionWithTxid(pool, body), fn).pipe(
    Effect.map(([result, txid]) => ({ result, txid })),
  );
