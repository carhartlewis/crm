import type { Db as Prisma } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect } from "effect";
import type { Pool } from "pg";
import { storeCall } from "../../platform/failures.ts";
import { inTransaction } from "../../platform/txid.ts";
import { LeaseLost } from "./errors.ts";
import type { DeliveryCompletion, HubStoreService } from "./hub-store.ts";
import { clockRows, dayWorkspaces } from "./store/clock-pg.ts";
import {
  claimDeliveries,
  finishCheckRuns,
  markDone,
  nextAttempt,
  releaseDeliveries,
} from "./store/delivery-pg.ts";
import { claimEvents } from "./store/dispatch-pg.ts";
import { causeChain, insertEventIn, insertEvents } from "./store/outbox-pg.ts";
import {
  checkPaused,
  dueKeys,
  expireLeases,
  failUnknownListeners,
  pendingKeys,
  prune,
  redrive,
  saveListenerState,
  staleListenerStates,
  unpauseDeliveries,
  workspaces,
} from "./store/repair-pg.ts";

export { insertEventIn } from "./store/outbox-pg.ts";

/**
 * The hub store on Postgres (ADR 0054, spec 8): raw SQL over the shared pool for the claims
 * (`FOR UPDATE SKIP LOCKED`, advisory locks, ON CONFLICT on partial indexes), and Prisma
 * transactions for `apply` and `reconcile`, which listeners write through. Each call is one named
 * effect (`storeCall`) that fails with a `StoreError` (ADR 0062). `newId` makes delivery ids.
 */
export function pgHubStore(
  pool: Pool,
  prisma: Prisma,
  newId: () => string = () => createId(ID_PREFIXES.hub_delivery),
): HubStoreService {
  const lost: DeliveryCompletion = { kind: "lost" };

  return {
    insertEvents: (rows) => storeCall("hub.insertEvents", () => insertEvents(pool, rows)),
    insertEventIn: (tx, row) => storeCall("hub.insertEventIn", () => insertEventIn(tx, row)),
    causeChain: (eventId, limit) =>
      storeCall("hub.causeChain", () => causeChain(pool, eventId, limit)),
    claimEvents: (limit, plan, route, planCheck) =>
      storeCall("hub.claimEvents", () => claimEvents(pool, newId, limit, plan, route, planCheck)),
    claimDeliveries: (key, limit, at, lease) =>
      storeCall("hub.claimDeliveries", () => claimDeliveries(pool, key, limit, at, lease)),
    completeDeliveries: (ids, lease, apply) =>
      inTransaction(
        prisma,
        "hub.completeDeliveries",
        Effect.fnUntraced(function* (tx) {
          const output = yield* apply(tx);

          if (!(yield* storeCall("hub.markDone", () => markDone(tx, ids, lease))))
            return yield* new LeaseLost();

          return yield* storeCall("hub.finishCheckRuns", () => finishCheckRuns(tx, ids, output));
        }),
      ).pipe(
        Effect.map((handedOff): DeliveryCompletion => ({ kind: "done", handedOff })),
        Effect.catchIf(
          (error): error is LeaseLost => error instanceof LeaseLost,
          () => Effect.succeed(lost),
        ),
      ),
    releaseDeliveries: (lease, releases) =>
      storeCall("hub.releaseDeliveries", () => releaseDeliveries(pool, lease, releases)),
    nextAttempt: (key) => storeCall("hub.nextAttempt", () => nextAttempt(pool, key)),
    expireLeases: (at) => storeCall("hub.expireLeases", () => expireLeases(pool, at)),
    unpauseDeliveries: (at) =>
      storeCall("hub.unpauseDeliveries", () => unpauseDeliveries(pool, at)),
    failUnknownListeners: (known, at) =>
      storeCall("hub.failUnknownListeners", () => failUnknownListeners(pool, known, at)),
    dueKeys: (at, limit) => storeCall("hub.dueKeys", () => dueKeys(pool, at, limit)),
    prune: (doneBefore, failedBefore, eventsBefore) =>
      storeCall("hub.prune", () => prune(pool, doneBefore, failedBefore, eventsBefore)),
    redrive: (filter, at) => storeCall("hub.redrive", () => redrive(pool, filter, at)),
    pendingKeys: (workspaceId, listener) =>
      storeCall("hub.pendingKeys", () => pendingKeys(pool, workspaceId, listener)),
    checkPaused: (workspaceId, listener) =>
      storeCall("hub.checkPaused", () => checkPaused(pool, workspaceId, listener)),
    staleListenerStates: (listeners, limit) =>
      storeCall("hub.staleListenerStates", () => staleListenerStates(pool, listeners, limit)),
    reconcileIn: (state, daily, at, rebuild) =>
      inTransaction(prisma, "hub.reconcileIn", (tx) =>
        rebuild(tx).pipe(
          Effect.andThen(
            storeCall("hub.saveListenerState", () => saveListenerState(tx, state, daily, at)),
          ),
        ),
      ),
    workspaces: () => storeCall("hub.workspaces", () => workspaces(pool)),
    clockRows: (from, to) => storeCall("hub.clockRows", () => clockRows(pool, from, to)),
    dayWorkspaces: () => storeCall("hub.dayWorkspaces", () => dayWorkspaces(pool)),
  };
}
