/** The deal writes of `Records`: stages, base amounts and the contacts on a deal. */
import { Invalid } from "@comp/core/api";
import { isCompanyId } from "@comp/core/company";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import {
  DEAL_FIELDS,
  DEFAULT_DEAL_STAGE,
  isContactId,
  isDealId,
  isDealStage,
  isLosingStage,
  normalizePatch,
  optionalText,
  REPORTING_CURRENCY,
  requiredText,
} from "@comp/core/records";
import { DateTime, Effect } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { DealBases } from "../money/deal-bases.ts";
import { RecordEvents } from "./record-events.ts";
import {
  baseFields,
  companyOf,
  createFields,
  type Raw,
  stageWrite,
  textOf,
} from "./record-rules.ts";
import {
  type Actor,
  archivedField,
  checkReferences,
  notFound,
  type PatchInput,
  splitPatch,
  toFields,
  touchActivity,
  writeIn,
} from "./record-writes.ts";
import type { DealsService } from "./records.ts";
import { type JsonValue, type RecordPatch, RecordStore, type RecordTx } from "./records-store.ts";

export const makeDeals = Effect.gen(function* () {
  const store = yield* RecordStore;
  const bases = yield* DealBases;
  const events = yield* RecordEvents;

  const create = Effect.fn("Records.deals.create")(function* (
    actor: Actor,
    input: Raw & { id: string; name: string; company_id: string },
  ) {
    if (!isDealId(input.id)) return yield* new Invalid({ message: "That deal id is not valid" });

    const name = requiredText(input.name, "Deal name");

    if (!name.ok) return yield* new Invalid({ message: name.message });

    if (!isCompanyId(input.company_id)) return yield* new Invalid({ message: "Choose a company" });

    const fields = createFields(DEAL_FIELDS, input, [
      "amount",
      "currency",
      "expected_close_date",
      "owner_id",
    ]);

    if (!fields.ok) return yield* new Invalid({ message: fields.message });

    const stage = input.stage ?? DEFAULT_DEAL_STAGE;

    if (!isDealStage(stage)) return yield* new Invalid({ message: "Choose a stage" });

    if (isLosingStage(stage)) return yield* new Invalid({ message: "A new deal can't start lost" });

    const ownerId =
      input.owner_id === undefined ? actor.userId : (fields.value["owner_id"] ?? null);

    const at = yield* DateTime.nowAsDate;

    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        if (yield* tx.exists("deal", input.id)) {
          return yield* new Invalid({ message: "A deal with this id already exists" });
        }

        yield* checkReferences(tx, workspaceId, { ownerId, companyId: input.company_id });

        const currency = fields.value["currency"] ?? REPORTING_CURRENCY;
        const base = yield* bases.lookup(workspaceId, fields.value["amount"] ?? null, currency);

        yield* tx.insert("deal", {
          ...toFields(fields.value),
          id: input.id,
          workspaceId,
          name: name.value,
          companyId: input.company_id,
          ownerId,
          currency,
          ...stageWrite(stage, null, at),
          ...baseFields(base),
        });
        yield* tx.event({
          type: "deal.created",
          payload: {},
          workspaceId,
          subjectId: input.id,
          actorUserId: actor.userId,
        });
      }),
    );

    yield* events.dealCreated(actor, input.id);

    return { txid };
  }, dieOnStoreError);

  const update = Effect.fn("Records.deals.update")(function* (
    actor: Actor,
    id: string,
    input: PatchInput,
  ) {
    if (!isDealId(id)) return yield* notFound("Deal");

    const { flag: archived, text } = splitPatch(input, "archived");
    const { stage, closed_reason: reasonInput, ...raw } = text;
    const patch = normalizePatch(DEAL_FIELDS, raw);

    if (!patch.ok) return yield* new Invalid({ message: patch.message });

    if (stage !== undefined && (stage === null || !isDealStage(stage))) {
      return yield* new Invalid({ message: "Choose a stage" });
    }

    const reason = optionalText(reasonInput ?? null, 500);

    if (!reason.ok) return yield* new Invalid({ message: reason.message });

    if (stage && isLosingStage(stage) && !reason.value) {
      return yield* new Invalid({ message: "Say why the deal closed" });
    }

    const at = yield* DateTime.nowAsDate;

    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        const current = yield* tx.get("deal", workspaceId, id);

        if (!current) return yield* notFound("Deal");

        yield* checkReferences(tx, workspaceId, {
          ownerId: patch.value["owner_id"],
          companyId: patch.value["company_id"],
        });

        const from = String(current["stage"]);

        const moved =
          stage !== undefined && stage !== from ? stageWrite(stage, reason.value, at) : null;

        const changes: RecordPatch = {
          ...toFields(patch.value),
          ...archivedField(archived, at),
          ...moved,
        };

        // A reason edited without a stage change.
        if (!moved && reasonInput !== undefined) changes["closedReason"] = reason.value;

        if (moved) changes["lastActivityAt"] = at;

        // A new amount or currency is converted again at today's rate.
        if (patch.value["amount"] !== undefined || patch.value["currency"] !== undefined) {
          const amount =
            patch.value["amount"] === undefined ? textOf(current["amount"]) : patch.value["amount"];

          const currency =
            patch.value["currency"] ?? textOf(current["currency"]) ?? REPORTING_CURRENCY;

          Object.assign(changes, baseFields(yield* bases.lookup(workspaceId, amount, currency)));
        }

        yield* tx.update("deal", workspaceId, id, changes);

        if (moved && stage) {
          const meta: JsonValue = moved.closedReason
            ? { from, to: stage, reason: moved.closedReason }
            : { from, to: stage };

          // The server makes ids only for activity it writes itself (stage changes).
          yield* tx.insert("activity", {
            id: createId(ID_PREFIXES.activity),
            workspaceId,
            type: "stage_change",
            occurredAt: at,
            dealId: id,
            companyId: current["companyId"],
            createdById: actor.userId,
            meta,
          });
          yield* touchActivity(tx, workspaceId, { companyId: companyOf(current) }, at);
          yield* tx.event({
            type: "deal.stage_changed",
            payload: {},
            workspaceId,
            subjectId: id,
            actorUserId: actor.userId,
          });
        }
      }),
    );

    if (stage !== undefined) yield* events.dealStageChanged(actor, id);

    return { txid };
  }, dieOnStoreError);

  const remove = Effect.fn("Records.deals.remove")(function* (actor: Actor, id: string) {
    if (!isDealId(id)) return yield* notFound("Deal");

    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        if (!(yield* tx.remove("deal", workspaceId, id))) return yield* notFound("Deal");
      }),
    );

    return { txid };
  }, dieOnStoreError);

  const attachContact = Effect.fn("Records.deals.attachContact")(function* (
    actor: Actor,
    dealId: string,
    contactId: string,
    roleInput: string | null | undefined,
  ) {
    if (!isDealId(dealId)) return yield* notFound("Deal");

    if (!isContactId(contactId)) return yield* notFound("Contact");

    const role = optionalText(roleInput ?? null, 80);

    if (!role.ok) return yield* new Invalid({ message: role.message });

    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        if (!(yield* tx.get("deal", workspaceId, dealId))) return yield* notFound("Deal");

        if (!(yield* tx.get("contact", workspaceId, contactId))) return yield* notFound("Contact");

        yield* tx.putDealContact({ dealId, contactId, workspaceId, role: role.value });
      }),
    );

    return { txid };
  }, dieOnStoreError);

  const detachContact = Effect.fn("Records.deals.detachContact")(function* (
    actor: Actor,
    dealId: string,
    contactId: string,
  ) {
    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        if (!(yield* tx.removeDealContact(workspaceId, dealId, contactId))) {
          return yield* notFound("Deal contact");
        }
      }),
    );

    return { txid };
  }, dieOnStoreError);

  const deals: DealsService = { create, update, remove, attachContact, detachContact };

  return deals;
});
