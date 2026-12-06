/**
 * The transaction steps the intel writes share: membership, the record references an activity
 * points at, and the upsert of one activity per thread or calendar event.
 */
import { Invalid, NoActiveWorkspace, type NotFound } from "@comp/core/api";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { DateTime, Effect } from "effect";
import { authorizeWorkspace } from "../companies/companies-rules.ts";
import type { IntelActor } from "./fact-sources-adapter.ts";
import type { ActivityRefs } from "./intel-rules.ts";
import type { IntelStoreService, IntelTx, LoggedActivity, SyncKey } from "./intel-store.ts";

/** What an intel write can refuse. */
export type IntelFailure = Invalid | NotFound | NoActiveWorkspace;

/** Membership, the write and the txid in one transaction; a refusal rolls it back. */
export const writeIn = <A extends object, E>(
  store: IntelStoreService,
  actor: IntelActor,
  apply: (workspaceId: string, tx: IntelTx) => Effect.Effect<A, E>,
) =>
  store
    .transact((tx) =>
      Effect.gen(function* () {
        const workspace = authorizeWorkspace({
          activeWorkspaceId: actor.activeWorkspaceId,
          isMember: actor.activeWorkspaceId
            ? yield* tx.isMember(actor.activeWorkspaceId, actor.userId)
            : false,
        });

        if (!workspace.ok) return yield* new NoActiveWorkspace({ message: workspace.message });

        return yield* apply(workspace.value, tx);
      }),
    )
    .pipe(Effect.map(({ result, txid }) => ({ ...result, txid })));

/** The company, contact and deal an activity points at, checked and filled in. */
const linkedRecords = Effect.fnUntraced(function* (
  tx: IntelTx,
  workspaceId: string,
  refs: ActivityRefs,
) {
  if (!refs.companyId && !refs.contactId && !refs.dealId) {
    return yield* new Invalid({ message: "Log it on a company, contact or deal" });
  }

  const contact = refs.contactId ? yield* tx.record("contact", workspaceId, refs.contactId) : null;
  const deal = refs.dealId ? yield* tx.record("deal", workspaceId, refs.dealId) : null;
  const company = refs.companyId ? yield* tx.record("company", workspaceId, refs.companyId) : null;

  if (refs.contactId && !contact) {
    return yield* new Invalid({ message: "That contact is not in this workspace" });
  }

  if (refs.dealId && !deal)
    return yield* new Invalid({ message: "That deal is not in this workspace" });

  if (refs.companyId && !company) {
    return yield* new Invalid({ message: "That company is not in this workspace" });
  }

  // An activity on a contact or deal also shows on their company.
  const linked: ActivityRefs = {
    companyId: refs.companyId ?? deal?.companyId ?? contact?.companyId ?? null,
    contactId: refs.contactId,
    dealId: refs.dealId,
  };

  return linked;
});

/** Moves `last_activity_at` forward on each linked record, never past now (future meetings). */
const touchAll = Effect.fnUntraced(function* (
  tx: IntelTx,
  workspaceId: string,
  refs: ActivityRefs,
  at: Date,
) {
  if (at > (yield* DateTime.nowAsDate)) return;

  const targets = [
    ["company", refs.companyId],
    ["contact", refs.contactId],
    ["deal", refs.dealId],
  ] as const;

  // At most three rows, in one transaction.
  for (const [table, id] of targets) {
    if (id) yield* tx.touch(table, workspaceId, id, at);
  }
});

/** Writes a thread or event on an already-authorized workspace transaction. */
export const upsertActivityInTx = Effect.fnUntraced(function* (
  tx: IntelTx,
  workspaceId: string,
  userId: string,
  key: SyncKey,
  keyValue: string,
  activity: Omit<LoggedActivity, "companyId" | "contactId" | "dealId">,
  refs: ActivityRefs,
) {
  const linked = yield* linkedRecords(tx, workspaceId, refs);
  const row: LoggedActivity = { ...activity, ...linked };
  const existing = yield* tx.activityBy(workspaceId, key, keyValue);
  const id = existing ?? createId(ID_PREFIXES.activity);

  if (existing) {
    yield* tx.updateActivity(workspaceId, existing, row);
  } else {
    yield* tx.insertActivity({
      ...row,
      id,
      workspaceId,
      createdById: userId,
      emailThreadId: key === "emailThreadId" ? keyValue : null,
      calendarEventId: key === "calendarEventId" ? keyValue : null,
    });
  }

  yield* touchAll(tx, workspaceId, linked, row.occurredAt);

  return { id, created: existing === null };
});
