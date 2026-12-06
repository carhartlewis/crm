/** The contact writes of `Records`: create (with duplicate checks), update and remove. */
import { Invalid } from "@comp/core/api";
import {
  CONTACT_FIELDS,
  contactName,
  duplicateMessage,
  findDuplicate,
  isContactId,
  isRecordSource,
  linkedinHandle,
  normalizePatch,
  requiredText,
} from "@comp/core/records";
import { DateTime, Effect } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { keepPrimaryContact } from "./primary-contact.ts";
import { RecordEvents } from "./record-events.ts";
import { companyOf, createFields, type Raw, textOf } from "./record-rules.ts";
import {
  type Actor,
  archivedField,
  camelCase,
  checkReferences,
  notFound,
  type PatchInput,
  splitPatch,
  toFields,
  writeIn,
} from "./record-writes.ts";
import type { ContactCreated, ContactsService, OnDuplicate } from "./records.ts";
import { type RecordPatch, type RecordRow, RecordStore, type RecordTx } from "./records-store.ts";

/** The columns a merge may fill on an existing contact, never replacing a value. */
const MERGE_FILLS = ["last_name", "email", "phone", "title", "linkedin_url", "company_id"] as const;

/** A contact row as the duplicate rules read it. */
const contactIdentity = (row: RecordRow) => ({
  firstName: textOf(row["firstName"]) ?? "",
  lastName: textOf(row["lastName"]),
  email: textOf(row["email"]),
  linkedinUrl: textOf(row["linkedinUrl"]),
  companyId: textOf(row["companyId"]),
  archived: Boolean(row["archivedAt"]),
});

export const makeContacts = Effect.gen(function* () {
  const store = yield* RecordStore;
  const events = yield* RecordEvents;

  const create = Effect.fn("Records.contacts.create")(function* (
    actor: Actor,
    input: Raw & { id: string; first_name: string },
    options: { readonly onDuplicate?: OnDuplicate } = {},
  ) {
    if (!isContactId(input.id)) {
      return yield* new Invalid({ message: "That contact id is not valid" });
    }

    const first = requiredText(input.first_name, "First name");

    if (!first.ok) return yield* new Invalid({ message: first.message });

    const fields = createFields(CONTACT_FIELDS, input, [
      "last_name",
      "email",
      "phone",
      "title",
      "linkedin_url",
      "company_id",
      "owner_id",
    ]);

    if (!fields.ok) return yield* new Invalid({ message: fields.message });

    const source = input["source"] ?? "manual";

    if (!isRecordSource(source)) return yield* new Invalid({ message: "Unknown source" });

    const onDuplicate = options.onDuplicate ?? (source === "search" ? "merge" : "refuse");

    const ownerId =
      input.owner_id === undefined ? actor.userId : (fields.value["owner_id"] ?? null);

    const person = {
      firstName: first.value,
      lastName: fields.value["last_name"] ?? null,
      email: fields.value["email"] ?? null,
      linkedinUrl: fields.value["linkedin_url"] ?? null,
      companyId: fields.value["company_id"] ?? null,
    };

    const { result, txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        if (yield* tx.exists("contact", input.id)) {
          return yield* new Invalid({ message: "A contact with this id already exists" });
        }

        // Agents, research and members add people at the same time: one check at a time.
        yield* tx.lock(`contact-identity:${workspaceId}`);

        const duplicate = findDuplicate(
          person,
          yield* tx.contactCandidates(workspaceId, {
            email: person.email,
            linkedinHandle: linkedinHandle(person.linkedinUrl),
            companyId: person.companyId,
          }),
          contactIdentity,
        );

        if (duplicate) {
          const existing = duplicate.contact;
          const archived = Boolean(existing["archivedAt"]);

          if (onDuplicate === "refuse") {
            const name = contactName({
              first_name: textOf(existing["firstName"]) ?? "",
              last_name: textOf(existing["lastName"]),
            });

            return yield* new Invalid({
              message: duplicateMessage(name, duplicate.reason, archived),
            });
          }

          const id = String(existing["id"]);
          const fills: RecordPatch = {};

          for (const column of MERGE_FILLS) {
            const value = fields.value[column];
            const field = camelCase(column);

            if (value && (existing[field] === null || existing[field] === undefined)) {
              fills[field] = value;
            }
          }

          yield* checkReferences(tx, workspaceId, { companyId: textOf(fills["companyId"]) });

          if (Object.keys(fills).length > 0) {
            yield* tx.update("contact", workspaceId, id, fills);

            if (fills["companyId"]) {
              yield* keepPrimaryContact(tx, workspaceId, {
                contactId: id,
                before: null,
                after: textOf(fills["companyId"]),
                active: !archived,
              });
            }
          }

          const found: Omit<ContactCreated, "txid"> = {
            id,
            created: false,
            duplicate: duplicate.reason,
            archived,
          };

          return found;
        }

        yield* checkReferences(tx, workspaceId, { ownerId, companyId: fields.value["company_id"] });

        yield* tx.insert("contact", {
          ...toFields(fields.value),
          id: input.id,
          workspaceId,
          firstName: first.value,
          ownerId,
          source,
        });

        yield* keepPrimaryContact(tx, workspaceId, {
          contactId: input.id,
          before: null,
          after: fields.value["company_id"] ?? null,
          active: true,
        });
        // Only a new contact: a merge into a duplicate is not a new person (ADR 0032).
        yield* tx.event({
          type: "contact.created",
          payload: {},
          workspaceId,
          subjectId: input.id,
          actorUserId: actor.userId,
        });

        const created: Omit<ContactCreated, "txid"> = { id: input.id, created: true };

        return created;
      }),
    );

    if (result.created) yield* events.contactCreated(actor, input.id);

    return { txid, ...result };
  }, dieOnStoreError);

  const update = Effect.fn("Records.contacts.update")(function* (
    actor: Actor,
    id: string,
    input: PatchInput,
  ) {
    if (!isContactId(id)) return yield* notFound("Contact");

    const { flag: archived, text } = splitPatch(input, "archived");
    const patch = normalizePatch(CONTACT_FIELDS, text);

    if (!patch.ok) return yield* new Invalid({ message: patch.message });

    const now = yield* DateTime.nowAsDate;

    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        const current = yield* tx.get("contact", workspaceId, id);

        if (!current) return yield* notFound("Contact");

        yield* checkReferences(tx, workspaceId, {
          ownerId: patch.value["owner_id"],
          companyId: patch.value["company_id"],
        });

        yield* tx.update("contact", workspaceId, id, {
          ...toFields(patch.value),
          ...archivedField(archived, now),
        });

        const company = patch.value["company_id"];

        yield* keepPrimaryContact(tx, workspaceId, {
          contactId: id,
          before: companyOf(current),
          after: company === undefined ? companyOf(current) : company,
          active: archived === undefined ? !current["archivedAt"] : !archived,
        });
      }),
    );

    return { txid };
  }, dieOnStoreError);

  const remove = Effect.fn("Records.contacts.remove")(function* (actor: Actor, id: string) {
    if (!isContactId(id)) return yield* notFound("Contact");

    const { txid } = yield* writeIn(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: RecordTx) {
        const current = yield* tx.get("contact", workspaceId, id);

        if (!current) return yield* notFound("Contact");

        // Hand the primary role on before the row goes.
        yield* keepPrimaryContact(tx, workspaceId, {
          contactId: id,
          before: companyOf(current),
          after: null,
          active: false,
        });

        yield* tx.remove("contact", workspaceId, id);
      }),
    );

    return { txid };
  }, dieOnStoreError);

  const contacts: ContactsService = { create, update, remove };

  return contacts;
});
