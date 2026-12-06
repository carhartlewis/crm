import { Invalid, NoActiveWorkspace, NotFound } from "@comp/core/api";
import { Effect } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { authorizeWorkspace } from "../companies/companies-rules.ts";
import type { RecordRow, RecordStoreService, RecordTx } from "./records-store.ts";

/** Who is acting: the session user and the session's (unverified) active workspace. */
export interface Actor {
  readonly userId: string;
  readonly activeWorkspaceId: string | null;
}

export type TxId = { readonly txid: number };

/**
 * The workspace `actor` may act in, checked inside the transaction: the active workspace, when
 * the user is a member of it.
 */
export const verifiedWorkspace = Effect.fnUntraced(function* (
  isMember: (workspaceId: string, userId: string) => Effect.Effect<boolean, StoreError>,
  actor: Actor,
) {
  const workspace = authorizeWorkspace({
    activeWorkspaceId: actor.activeWorkspaceId,
    isMember: actor.activeWorkspaceId
      ? yield* isMember(actor.activeWorkspaceId, actor.userId)
      : false,
  });

  if (!workspace.ok) return yield* new NoActiveWorkspace({ message: workspace.message });

  return workspace.value;
});

/**
 * One write: the membership check, `apply` and the txid all happen in one transaction, and
 * `apply` receives the verified workspace. A failure of `apply` rolls the write back.
 */
export const writeIn = <A, E>(
  store: RecordStoreService,
  actor: Actor,
  apply: (workspaceId: string, tx: RecordTx) => Effect.Effect<A, E | StoreError>,
) =>
  store.transact((tx) =>
    Effect.flatMap(verifiedWorkspace(tx.isMember, actor), (workspaceId) => apply(workspaceId, tx)),
  );

/** A PATCH body as the HttpApi schema decoded it: text columns plus boolean flags. */
export type PatchInput = Readonly<Record<string, string | boolean | null | undefined>>;

/**
 * Splits a PATCH body into its boolean flag (`archived`, `completed`) and its text columns. The
 * schema already typed every column as text, so anything else is dropped.
 */
export function splitPatch(input: PatchInput, flag: string) {
  const text: Record<string, string | null | undefined> = {};

  for (const [key, value] of Object.entries(input)) {
    if (key !== flag && value !== true && value !== false) text[key] = value;
  }

  const raw = input[flag];

  return { flag: raw === true || raw === false ? raw : undefined, text };
}

/** `owner_id` → `ownerId`: synced columns to the ORM's field names. */
export function camelCase(column: string) {
  return column.replaceAll(/_([a-z])/g, (_, letter: string) => letter.toUpperCase());
}

export function toFields(patch: RecordRow): RecordRow {
  return Object.fromEntries(
    Object.entries(patch).map(([column, value]) => [camelCase(column), value]),
  );
}

/**
 * Checks the ids a patch points at: an owner must be a member of the workspace, a company or
 * contact must be a row in it. Fails with the first problem.
 */
export const checkReferences = Effect.fnUntraced(function* (
  tx: RecordTx,
  workspaceId: string,
  refs: {
    readonly ownerId?: string | null | undefined;
    readonly companyId?: string | null | undefined;
    readonly contactId?: string | null | undefined;
    readonly dealId?: string | null | undefined;
  },
) {
  if (refs.ownerId && !(yield* tx.isMember(workspaceId, refs.ownerId))) {
    return yield* new Invalid({ message: "The owner must be a member of this workspace" });
  }

  if (refs.companyId && !(yield* tx.get("company", workspaceId, refs.companyId))) {
    return yield* new Invalid({ message: "That company is not in this workspace" });
  }

  if (refs.contactId && !(yield* tx.get("contact", workspaceId, refs.contactId))) {
    return yield* new Invalid({ message: "That contact is not in this workspace" });
  }

  if (refs.dealId && !(yield* tx.get("deal", workspaceId, refs.dealId))) {
    return yield* new Invalid({ message: "That deal is not in this workspace" });
  }
});

export const notFound = (kind: string) => new NotFound({ message: `${kind} not found` });

/** `archived: true` stamps `now`, `false` clears it, absent leaves it. */
export function archivedField(archived: boolean | undefined, now: Date) {
  if (archived === undefined) return {};

  return { archivedAt: archived ? now : null };
}

/** Moves the records' `last_activity_at` forward to `at` (never back). */
export const touchActivity = Effect.fnUntraced(function* (
  tx: RecordTx,
  workspaceId: string,
  refs: { companyId?: string | null; contactId?: string | null; dealId?: string | null },
  at: Date,
) {
  for (const [table, id] of [
    ["company", refs.companyId],
    ["contact", refs.contactId],
    ["deal", refs.dealId],
  ] as const) {
    if (!id) continue;

    const row = yield* tx.get(table, workspaceId, id);
    const last = row?.["lastActivityAt"];

    if (row && (!(last instanceof Date) || last < at)) {
      yield* tx.update(table, workspaceId, id, { lastActivityAt: at });
    }
  }
});
