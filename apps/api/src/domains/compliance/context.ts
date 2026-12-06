import { Forbidden, Invalid, NoActiveWorkspace, NotFound } from "@comp/core/api";
import { type IdPrefix, isRecordId } from "@comp/core/ids";
import { type FieldSpec, normalizeField } from "@comp/core/records";
import { type Effect, Schema } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import type { Written } from "../../platform/txid.ts";

/**
 * What every compliance service shares (spec 11, 12): one transaction per write with the txid,
 * the caller's verified membership and role, the events the write records, and the typed
 * refusals the HttpApi groups declare. `context-pg.ts` runs the transactions and declares the
 * Promise shapes (`ComplianceDeps`, `WriteCtx`, `ReadCtx`) the Postgres adapters write with.
 */

export type ComplianceError = NotFound | NoActiveWorkspace | Invalid | Forbidden;

/** A store call of a compliance service: a refusal the caller gets, or a store failure. */
export type StoreCall<A> = Effect.Effect<A, ComplianceError | StoreError>;

/** A write's store call: its result and the txid it committed in. */
export type WriteCall<A> = StoreCall<Written<A>>;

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

/**
 * A refusal thrown inside a transaction's Promise code, so the write rolls back and the caller
 * gets `error` in the error channel.
 */
export class Refusal extends Schema.TaggedError<Refusal>()("Refusal", {
  error: Schema.Union([NotFound, NoActiveWorkspace, Invalid, Forbidden]),
}) {}

export const notFound = (what: string) =>
  new Refusal({ error: new NotFound({ message: `No ${what} with that id in this workspace.` }) });

export const invalid = (message: string) => new Refusal({ error: new Invalid({ message }) });

export const forbidden = (message: string) => new Refusal({ error: new Forbidden({ message }) });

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

/** A write's result without its value: what the endpoints answer. */
export const txidOf = <A>(written: Written<A>) => ({ txid: written.txid });
