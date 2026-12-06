import { NoActiveWorkspace } from "@comp/core/api";
import type { Db } from "@comp/core/db";
import type { HubEventInput } from "@comp/core/events";
import type { IdPrefix } from "@comp/core/ids";
import { DateTime, Effect, FiberSet } from "effect";
import type { HubRecorder } from "../hub/hub-recorder-adapter.ts";
import type { Actor } from "../records/record-writes.ts";
import { StoreError } from "../../platform/failures.ts";
import { type DbTx, inTransaction, transact } from "../../platform/txid.ts";
import {
  type Caller,
  Refusal,
  type StoreCall,
  strongestRole,
  invalid,
  type WriteCall,
} from "./context.ts";
import type { ComplianceFiles } from "./files-adapter.ts";

/**
 * The Postgres side of the compliance services (spec 11, 12): membership reads and the one
 * transaction each write or read runs in. A `Refusal` thrown inside rolls the transaction back
 * and reaches the caller as its error; any other rejection is a `StoreError`.
 */

/** What the compliance store adapters share: `ComplianceKit` in the app, hand-made in tests. */
export interface ComplianceDeps {
  readonly db: Db;
  readonly hub: HubRecorder;
  readonly files: ComplianceFiles;
  /**
   * The Effect `Clock`'s time, for Promise code that cannot read the `Clock`. A compliance write
   * or read gets its time as `ctx.now`, from `DateTime.nowAsDate`.
   */
  readonly now: () => Date;
  readonly newId: (prefix: IdPrefix) => string;
}

/** Runs an effect in the context of the write or read that called the store. */
export type RunEffect = <B, E>(effect: Effect.Effect<B, E>) => Promise<B>;

/** A write's view of its transaction. */
export interface WriteCtx {
  readonly tx: DbTx;
  readonly caller: Caller;
  readonly now: Date;
  /** Runs an effect that takes `tx` (a hub writer) inside this transaction. */
  readonly run: RunEffect;
  /** Records an event in this transaction, as the caller (spec 8.1). */
  readonly event: (event: HubEventInput) => Promise<void>;
}

/** A read's view of its transaction. */
export interface ReadCtx {
  readonly tx: DbTx;
  readonly caller: Caller;
  readonly now: Date;
  /** Runs an effect that takes `tx` (a hub reader) inside this transaction. */
  readonly run: RunEffect;
}

/** The caller's role in a workspace (`strongestRole`), or null when they are not a member. */
export async function roleIn(tx: DbTx, workspaceId: string, userId: string) {
  const member = await tx.orm.public.Member.where({ organizationId: workspaceId, userId }).first();

  return member ? strongestRole(member.role) : null;
}

/** The verified caller, or a refusal when they have no active workspace or are not its member. */
export async function callerIn(tx: DbTx, actor: Actor): Promise<Caller> {
  if (!actor.activeWorkspaceId) {
    throw new Refusal({ error: new NoActiveWorkspace({ message: "Choose a workspace first." }) });
  }

  const role = await roleIn(tx, actor.activeWorkspaceId, actor.userId);

  if (!role) {
    throw new Refusal({
      error: new NoActiveWorkspace({ message: "You are not a member of this workspace." }),
    });
  }

  return { userId: actor.userId, workspaceId: actor.activeWorkspaceId, role };
}

/** Throws unless `userId` is a member of the caller's workspace; null passes. */
export async function requireMember(tx: DbTx, workspaceId: string, userId: string | null) {
  if (userId === null) return null;

  if (!(await roleIn(tx, workspaceId, userId))) {
    throw invalid("That person is not a member of this workspace.");
  }

  return userId;
}

/** The workspace's first owner, who takes hub tasks no one else owns. */
export async function workspaceOwner(tx: DbTx, workspaceId: string) {
  const owners = await tx.orm.public.Member.where({ organizationId: workspaceId })
    .orderBy((member) => member.createdAt.asc())
    .all();

  return owners.find((member) => member.role.split(",").includes("owner"))?.userId ?? null;
}

/** The store operation of a compliance write or read. */
const operationOf = (label: string) => `compliance: ${label}`;

/** A rejection inside a transaction: the refusal it threw, or a `StoreError` named by `label`. */
const failureOf = (label: string) => (cause: unknown) =>
  cause instanceof Refusal ? cause.error : new StoreError({ operation: operationOf(label), cause });

/**
 * One write: membership, `apply` and the txid in one transaction, at the `Clock`'s time. Events
 * recorded through `ctx.event` exist only if it commits; dispatch wakes after the commit.
 * `ctx.run` runs an effect (a hub writer that takes `tx`) in the caller's context.
 */
export function complianceWrite(deps: ComplianceDeps) {
  return <A>(actor: Actor, label: string, apply: (ctx: WriteCtx) => Promise<A>): WriteCall<A> =>
    Effect.scoped(
      Effect.gen(function* () {
        const now = yield* DateTime.nowAsDate;
        const run = yield* FiberSet.makeRuntimePromise();
        let recorded = 0;

        const written = yield* transact(deps.db, operationOf(label), (tx) =>
          Effect.tryPromise({
            try: async () => {
              const caller = await callerIn(tx, actor);

              return apply({
                tx,
                caller,
                now,
                run,
                event: async (event) => {
                  await deps.hub.record(tx, {
                    actorUserId: caller.userId,
                    ...event,
                    workspaceId: caller.workspaceId,
                  });
                  recorded += 1;
                },
              });
            },
            catch: failureOf(label),
          }),
        );

        if (recorded > 0) deps.hub.wake();

        return written;
      }),
    );
}

/** One read in a transaction, after the membership check, at the `Clock`'s time. */
export function complianceRead(deps: ComplianceDeps) {
  return <A>(actor: Actor, label: string, read: (ctx: ReadCtx) => Promise<A>): StoreCall<A> =>
    Effect.scoped(
      Effect.gen(function* () {
        const now = yield* DateTime.nowAsDate;
        const run = yield* FiberSet.makeRuntimePromise();

        return yield* inTransaction(deps.db, operationOf(label), (tx) =>
          Effect.tryPromise({
            try: async () => read({ tx, caller: await callerIn(tx, actor), now, run }),
            catch: failureOf(label),
          }),
        );
      }),
    );
}
