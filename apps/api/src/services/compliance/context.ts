import { Forbidden, Invalid, NoActiveWorkspace, NotFound } from "@comp/core/api";
import type { Db } from "@comp/core/db";
import type { HubEventInput } from "@comp/core/events";
import { type IdPrefix, isRecordId } from "@comp/core/ids";
import { type FieldSpec, normalizeField } from "@comp/core/records";
import { Effect } from "effect";
import type { HubRecordInput } from "../hub/hub-store.ts";
import type { Actor } from "../record-writes.ts";
import { type DbTx, transactWithTxid } from "../txid.ts";
import type { ComplianceFiles } from "./files.ts";

/**
 * What every compliance service shares (spec 11, 12): one transaction per write with the txid,
 * the caller's verified membership and role, the events the write records, and the typed
 * refusals the HttpApi groups declare.
 */

export type ComplianceError = NotFound | NoActiveWorkspace | Invalid | Forbidden;

/** How a write reached the API, for proofs and tasks: a member, the agent or a workflow step. */
export type Origin = "member" | "agent" | "workflow";

export type MemberRole = "owner" | "admin" | "member";

/** A verified member acting in their active workspace. */
export interface Caller {
  readonly userId: string;
  readonly workspaceId: string;
  readonly role: MemberRole;
}

/** Owners and admins: adopt frameworks, accept risks, archive records, pause evidence (spec 12). */
export const isManager = (role: MemberRole) => role === "owner" || role === "admin";

/** The hub's part in a write: record events in the write's transaction, wake it after commit. */
export interface HubRecorder {
  readonly record: (tx: DbTx, event: HubRecordInput) => Promise<void>;
  readonly wake: () => void;
}

export interface ComplianceDeps {
  readonly db: Db;
  readonly hub: HubRecorder;
  readonly files: ComplianceFiles;
  readonly now: () => Date;
  readonly newId: (prefix: IdPrefix) => string;
}

/** A write's view of its transaction. */
export interface WriteCtx {
  readonly tx: DbTx;
  readonly caller: Caller;
  readonly now: Date;
  /** Records an event in this transaction, as the caller (spec 8.1). */
  readonly event: (event: HubEventInput) => Promise<void>;
}

export interface ReadCtx {
  readonly tx: DbTx;
  readonly caller: Caller;
  readonly now: Date;
}

/** A refusal thrown inside a transaction, so the write rolls back and the caller gets `error`. */
export class Refusal extends Error {
  constructor(readonly error: ComplianceError) {
    super(error.message);
  }
}

export const notFound = (what: string) =>
  new Refusal(new NotFound({ message: `No ${what} with that id in this workspace.` }));

export const invalid = (message: string) => new Refusal(new Invalid({ message }));

export const forbidden = (message: string) => new Refusal(new Forbidden({ message }));

/** Throws unless the caller is an owner or admin. */
export function requireManager(caller: Caller, action: string) {
  if (!isManager(caller.role)) throw forbidden(`Only owners and admins can ${action}.`);
}

/** Throws unless `id` is a record id of this kind. */
export function requireId(prefix: IdPrefix, id: string, what: string) {
  if (!isRecordId(prefix, id)) throw invalid(`That ${what} id is not valid.`);

  return id;
}

const ROLES: readonly MemberRole[] = ["owner", "admin", "member"];

/** A stored member role: better-auth keeps a comma-separated list; the strongest role counts. */
export function strongestRole(stored: string): MemberRole {
  const roles = new Set(stored.split(",").map((role) => role.trim()));

  return ROLES.find((role) => roles.has(role)) ?? "member";
}

/** The caller's role in a workspace (`strongestRole`), or null when they are not a member. */
export async function roleIn(tx: DbTx, workspaceId: string, userId: string) {
  const member = await tx.orm.public.Member.where({ organizationId: workspaceId, userId }).first();

  return member ? strongestRole(member.role) : null;
}

/** The verified caller, or a refusal when they have no active workspace or are not its member. */
export async function callerIn(tx: DbTx, actor: Actor): Promise<Caller> {
  if (!actor.activeWorkspaceId) {
    throw new Refusal(new NoActiveWorkspace({ message: "Choose a workspace first." }));
  }

  const role = await roleIn(tx, actor.activeWorkspaceId, actor.userId);

  if (!role) {
    throw new Refusal(
      new NoActiveWorkspace({ message: "You are not a member of this workspace." }),
    );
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

/** An ISO time from a request, or a refusal; undefined stays undefined and null clears. */
export function parseTime(value: string | null | undefined, field: string) {
  if (value === undefined || value === null) return value;

  const time = new Date(value);

  if (Number.isNaN(time.getTime())) throw invalid(`${field} is not a valid time.`);

  return time;
}

/**
 * A field of a compliance record by the rule its kind shares with the editors
 * (`@comp/core/records`, spec 4.11): the stored value, or undefined when it is not sent.
 */
export function fieldValue(spec: FieldSpec, value: string | null | undefined) {
  if (value === undefined) return undefined;

  const result = normalizeField(spec, value);

  if (!result.ok) throw invalid(`${spec.label}: ${result.message}.`);

  return result.value;
}

/** A field that must have a value, such as a name or a person's email. */
export function requiredValue(spec: FieldSpec, value: string) {
  const text = fieldValue(spec, value);

  if (text === null || text === undefined) throw invalid(`${spec.label} cannot be empty.`);

  return text;
}

/** Trimmed text, or null when empty; refuses text over `max` characters. */
export function optionalText(value: string | null | undefined, field: string, max = 10_000) {
  if (value === undefined) return undefined;

  const text = value?.trim() ?? "";

  if (text.length > max) throw invalid(`${field} is at most ${max} characters.`);

  return text === "" ? null : text;
}

/** Trimmed text that must not be empty. */
export function requiredText(value: string, field: string, max = 300) {
  const text = value.trim();

  if (text === "") throw invalid(`${field} cannot be empty.`);

  if (text.length > max) throw invalid(`${field} is at most ${max} characters.`);

  return text;
}

const failure = (cause: unknown, label: string) =>
  cause instanceof Refusal
    ? Effect.fail(cause.error)
    : Effect.logError(`compliance: ${label} failed`, cause).pipe(Effect.andThen(Effect.die(cause)));

/**
 * One write: membership, `apply` and the txid in one transaction. Events recorded through
 * `ctx.event` exist only if it commits; dispatch wakes after the commit.
 */
export function complianceWrite(deps: ComplianceDeps) {
  return <A>(
    actor: Actor,
    label: string,
    apply: (ctx: WriteCtx) => Promise<A>,
  ): Effect.Effect<{ readonly result: A; readonly txid: number }, ComplianceError> =>
    Effect.tryPromise({
      try: async () => {
        let recorded = 0;

        const written = await transactWithTxid(deps.db, async (tx) => {
          const caller = await callerIn(tx, actor);

          return apply({
            tx,
            caller,
            now: deps.now(),
            event: async (event) => {
              await deps.hub.record(tx, {
                actorUserId: caller.userId,
                ...event,
                workspaceId: caller.workspaceId,
              });
              recorded += 1;
            },
          });
        });

        if (recorded > 0) deps.hub.wake();

        return written;
      },
      catch: (cause) => cause,
    }).pipe(Effect.catch((cause) => failure(cause, label)));
}

/** One read in a transaction, after the membership check. */
export function complianceRead(deps: ComplianceDeps) {
  return <A>(
    actor: Actor,
    label: string,
    read: (ctx: ReadCtx) => Promise<A>,
  ): Effect.Effect<A, ComplianceError> =>
    Effect.tryPromise({
      try: () =>
        deps.db.transaction(async (tx) =>
          read({ tx, caller: await callerIn(tx, actor), now: deps.now() }),
        ),
      catch: (cause) => cause,
    }).pipe(Effect.catch((cause) => failure(cause, label)));
}

/** A write's result without its value: what the endpoints answer. */
export const txidOf = <A>(written: { readonly txid: number; readonly result: A }) => ({
  txid: written.txid,
});
