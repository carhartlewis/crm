/** The activity writes of `Records`: notes, calls, emails, meetings and tasks members log. */
import { Invalid } from "@comp/core/api";
import {
  isActivityId,
  isLoggedActivityType,
  optionalProse,
  optionalText,
} from "@comp/core/records";
import { DateTime, Effect } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { companyOf, instant, type Raw } from "./record-rules.ts";
import {
  type Actor,
  checkReferences,
  notFound,
  type PatchInput,
  splitPatch,
  touchActivity,
  writeIn,
} from "./record-writes.ts";
import type { ActivitiesService } from "./records.ts";
import { type RecordPatch, RecordStore, type RecordTx } from "./records-store.ts";

export const makeActivities = Effect.gen(function* () {
  const store = yield* RecordStore;

  const create = Effect.fn("Records.activities.create")(function* (
    actor: Actor,
    input: Raw & { id: string; type: string },
  ) {
    if (!isActivityId(input.id)) {
      return yield* new Invalid({ message: "That activity id is not valid" });
    }

    if (!isLoggedActivityType(input.type)) {
      return yield* new Invalid({ message: "Choose a note, call, email, meeting or task" });
    }

    const subject = optionalText(input.subject ?? null, 300);
    const body = optionalProse(input.body ?? null);

    if (!subject.ok) return yield* new Invalid({ message: subject.message });

    if (!body.ok) return yield* new Invalid({ message: body.message });

    if (!subject.value && !body.value) {
      return yield* new Invalid({ message: "Write something first" });
    }

    const occurredAt = instant(input.occurred_at, yield* DateTime.nowAsDate);
    const dueAt = instant(input.due_at, null);

    if (!occurredAt) return yield* new Invalid({ message: "That time is not valid" });

    if (input.due_at && !dueAt)
      return yield* new Invalid({ message: "That due date is not valid" });

    const refs = {
      companyId: input.company_id || null,
      contactId: input.contact_id || null,
      dealId: input.deal_id || null,
    };

    if (!refs.companyId && !refs.contactId && !refs.dealId) {
      return yield* new Invalid({ message: "Log it on a company, contact or deal" });
    }

    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        if (yield* tx.exists("activity", input.id)) {
          return yield* new Invalid({ message: "This activity already exists" });
        }

        yield* checkReferences(tx, workspaceId, refs);

        // An activity on a contact or deal also shows on their company.
        const contact = refs.contactId
          ? yield* tx.get("contact", workspaceId, refs.contactId)
          : null;

        const deal = refs.dealId ? yield* tx.get("deal", workspaceId, refs.dealId) : null;

        const companyId = refs.companyId ?? companyOf(deal) ?? companyOf(contact);

        yield* tx.insert("activity", {
          id: input.id,
          workspaceId,
          type: input.type,
          subject: subject.value,
          body: body.value,
          occurredAt,
          dueAt: input.type === "task" ? dueAt : null,
          companyId,
          contactId: refs.contactId,
          dealId: refs.dealId,
          createdById: actor.userId,
        });

        yield* touchActivity(tx, workspaceId, { ...refs, companyId }, occurredAt);
      }),
    );

    return { txid };
  }, dieOnStoreError);

  const update = Effect.fn("Records.activities.update")(function* (
    actor: Actor,
    id: string,
    request: PatchInput,
  ) {
    if (!isActivityId(id)) return yield* notFound("Activity");

    const { flag: completed, text: input } = splitPatch(request, "completed");
    const patch: RecordPatch = {};

    if (input.subject !== undefined) {
      const subject = optionalText(input.subject, 300);

      if (!subject.ok) return yield* new Invalid({ message: subject.message });

      patch["subject"] = subject.value;
    }

    if (input.body !== undefined) {
      const body = optionalProse(input.body);

      if (!body.ok) return yield* new Invalid({ message: body.message });

      patch["body"] = body.value;
    }

    if (input.due_at !== undefined) {
      const dueAt = instant(input.due_at, null);

      if (input.due_at && !dueAt) {
        return yield* new Invalid({ message: "That due date is not valid" });
      }

      patch["dueAt"] = dueAt;
    }

    if (completed !== undefined)
      patch["completedAt"] = completed ? yield* DateTime.nowAsDate : null;

    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        if (!(yield* tx.update("activity", workspaceId, id, patch))) {
          return yield* notFound("Activity");
        }
      }),
    );

    return { txid };
  }, dieOnStoreError);

  const remove = Effect.fn("Records.activities.remove")(function* (actor: Actor, id: string) {
    if (!isActivityId(id)) return yield* notFound("Activity");

    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        if (!(yield* tx.remove("activity", workspaceId, id))) return yield* notFound("Activity");
      }),
    );

    return { txid };
  }, dieOnStoreError);

  const activities: ActivitiesService = { create, update, remove };

  return activities;
});
