/** The Prisma 8 adapter of `IntelStore` (ADR 0062). Row times come from the Effect `Clock`. */
import type { Db } from "@comp/core/db";
import type { ContactFactField } from "@comp/core/records";
import { DateTime, Effect } from "effect";
import { storeCall } from "../../platform/failures.ts";
import { type DbTx, transact } from "../../platform/txid.ts";
import type { JsonValue } from "../records/records-store.ts";
import type { IntelStoreService, IntelTx, RecordRef } from "./intel-store.ts";

/** The Prisma field of each fact column. */
const CONTACT_COLUMNS = {
  email: "email",
  phone: "phone",
  title: "title",
  image_url: "imageUrl",
  seniority: "seniority",
  function: "function",
  linkedin_url: "linkedinUrl",
  twitter_url: "twitterUrl",
  github_url: "githubUrl",
} as const satisfies Record<ContactFactField, string>;

/** The parts of a record row a touch needs. */
const ref = (row: { companyId?: string | null; lastActivityAt: Date | null } | null) =>
  row ? { companyId: row.companyId ?? null, lastActivityAt: row.lastActivityAt } : null;

/** One store call that also stamps the row with the current time. */
const stamped = <A>(operation: string, call: (now: Date) => Promise<A>) =>
  Effect.flatMap(DateTime.nowAsDate, (now) => storeCall(operation, () => call(now)));

function intelTx(tx: DbTx): IntelTx {
  const orm = tx.orm.public;

  const readRecord = async (
    table: "company" | "contact" | "deal",
    workspaceId: string,
    id: string,
  ): Promise<RecordRef | null> => {
    if (table === "company") {
      const row = await orm.Company.where({ id, workspaceId }).first();

      return row ? { companyId: row.id, lastActivityAt: row.lastActivityAt } : null;
    }

    if (table === "contact") return ref(await orm.Contact.where({ id, workspaceId }).first());

    return ref(await orm.Deal.where({ id, workspaceId }).first());
  };

  return {
    isMember: (workspaceId, userId) =>
      storeCall(
        "intel.isMember",
        async () =>
          (await orm.Member.where({ organizationId: workspaceId, userId }).first()) !== null,
      ),
    record: (table, workspaceId, id) =>
      storeCall("intel.record", () => readRecord(table, workspaceId, id)),
    touch: (table, workspaceId, id, at) =>
      stamped("intel.touch", async (now) => {
        const row = await readRecord(table, workspaceId, id);

        if (!row || (row.lastActivityAt !== null && row.lastActivityAt >= at)) return;

        const values = { lastActivityAt: at, updatedAt: now };

        await (table === "company"
          ? orm.Company.where({ id, workspaceId }).update(values)
          : table === "contact"
            ? orm.Contact.where({ id, workspaceId }).update(values)
            : orm.Deal.where({ id, workspaceId }).update(values));
      }),
    fact: (workspaceId, id) =>
      storeCall("intel.fact", async () => {
        const row = await orm.ContactFact.where({ id, workspaceId }).first();

        // SAFETY: `evidence` is the JSON this service wrote.
        return row ? { ...row, evidence: (row.evidence ?? null) as JsonValue } : null;
      }),
    factIds: (workspaceId, contactId, field, status) =>
      storeCall("intel.factIds", async () =>
        (
          await orm.ContactFact.where({ workspaceId, contactId, field, status }).select("id").all()
        ).map((row) => row.id),
      ),
    factValues: (workspaceId, contactId, field, status) =>
      storeCall("intel.factValues", async () =>
        (
          await orm.ContactFact.where({ workspaceId, contactId, field, status })
            .select("value")
            .all()
        ).map((row) => row.value),
      ),
    contactSource: (workspaceId, contactId) =>
      storeCall(
        "intel.contactSource",
        async () =>
          (await orm.Contact.where({ id: contactId, workspaceId }).first())?.source ?? null,
      ),
    contactValue: (workspaceId, contactId, field) =>
      storeCall("intel.contactValue", async () => {
        const row = await orm.Contact.where({ id: contactId, workspaceId }).first();

        return row ? row[CONTACT_COLUMNS[field]]?.trim() || null : null;
      }),
    setContactValue: (workspaceId, contactId, field, value, extra = {}) =>
      stamped("intel.setContactValue", async (now) => {
        await orm.Contact.where({ id: contactId, workspaceId }).update({
          [CONTACT_COLUMNS[field]]: value,
          ...extra,
          updatedAt: now,
        });
      }),
    insertFact: (row) =>
      stamped("intel.insertFact", async (now) => {
        await orm.ContactFact.create({
          ...row,
          // SAFETY: a JSON array of strings.
          evidence: row.evidence as never,
          observedAt: now,
          createdAt: now,
          updatedAt: now,
        });
      }),
    updateFact: (workspaceId, id, patch) =>
      stamped("intel.updateFact", async (now) => {
        await orm.ContactFact.where({ id, workspaceId }).update({ ...patch, updatedAt: now });
      }),
    putBrief: (row) =>
      stamped("intel.putBrief", async (now) => {
        // SAFETY: the sections object this service built.
        const values = { ...row, sections: row.sections as never, updatedAt: now };

        await orm.ContactBrief.upsert({ create: values, update: values });
      }),
    activityBy: (workspaceId, key, value) =>
      storeCall(
        "intel.activityBy",
        async () => (await orm.Activity.where({ workspaceId, [key]: value }).first())?.id ?? null,
      ),
    insertActivity: (row) =>
      stamped("intel.insertActivity", async (now) => {
        // SAFETY: `meta` is a JSON object this service built.
        await orm.Activity.create({
          ...row,
          meta: row.meta as never,
          createdAt: now,
          updatedAt: now,
        });
      }),
    updateActivity: (workspaceId, id, row) =>
      stamped("intel.updateActivity", async (now) => {
        await orm.Activity.where({ id, workspaceId }).update({
          ...row,
          // SAFETY: as above.
          meta: row.meta as never,
          updatedAt: now,
        });
      }),
  };
}

export function prismaIntelStore(db: Db): IntelStoreService {
  return { transact: (f) => transact(db, "intel.transact", (tx) => f(intelTx(tx))) };
}
