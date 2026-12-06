import { Effect } from "effect";
import { storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";

/**
 * Every SQL statement that writes a hub column (spec 5.6) lives in this folder, as
 * `workflow-draft-columns.ts` is for ADR 0042: derived control and evidence columns, signals,
 * source links, signal proofs, hub tasks, hub risks and their control links, trust claims and
 * score days. The hub writers are the only callers; an API service that must write these rows
 * calls a writer as a library function in its own transaction. `columns.test.ts` fails when
 * other code writes them. Each statement is one named effect (ADR 0062); statements that
 * recompute rows lock them first, in id order.
 */

/** Holds `key` until the transaction ends: one source's signals refresh one at a time. */
export const advisoryLock = (tx: DbTx, key: string) =>
  storeCall("hub.advisoryLock", () =>
    tx.execute(
      tx.raw.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`.affectedCount().build(),
    ),
  ).pipe(Effect.asVoid);

/** Holds `key` in shared mode until the transaction ends: many holders, but no `advisoryLock`. */
export const sharedAdvisoryLock = (tx: DbTx, key: string) =>
  storeCall("hub.sharedAdvisoryLock", () =>
    tx.execute(
      tx.raw.sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${key}, 0))`
        .affectedCount()
        .build(),
    ),
  ).pipe(Effect.asVoid);
