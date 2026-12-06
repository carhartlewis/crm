/** The Prisma 8 adapter of `RecordStore` (ADR 0062). */
import type { Db } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { DateTime, Effect } from "effect";
import type { Pool } from "pg";
import { storeCall } from "../../platform/failures.ts";
import { type DbTx, transact } from "../../platform/txid.ts";
import { insertEventIn } from "../hub/hub-store-pg.ts";
import { outboxRow } from "../hub/outbox.ts";
import type { RecordRow, RecordStoreService, RecordTable, RecordTx } from "./records-store.ts";

/**
 * The ORM collections by table. Their row types differ, so this module talks to them through
 * the operations every collection shares; callers pass rows the contract accepts.
 */
interface Collection {
  where(filter: RecordRow): {
    first(): Promise<RecordRow | null>;
    update(patch: RecordRow): Promise<RecordRow | null>;
    delete(): Promise<RecordRow | null>;
  };
  create(row: RecordRow): Promise<RecordRow>;
}

/** What this module needs of an ORM collection, whatever its row type. */
interface OrmCollection {
  where(filter: never): {
    first(): Promise<object | null>;
    update(patch: never): Promise<object | null>;
    delete(): Promise<object | null>;
  };
  create(row: never): Promise<object>;
}

/**
 * One ORM collection behind the shared `Collection` operations. Its own row type is narrower
 * than `RecordRow`; callers pass rows its contract accepts (the HttpApi schema and the record
 * rules decide the fields), and every row it returns is a record of column values.
 */
function collection(orm: OrmCollection): Collection {
  return {
    where: (filter) => {
      // SAFETY: `filter` names only this table's columns (see above).
      const query = orm.where(filter as never);

      return {
        // SAFETY: the ORM returns a row of column values, or `null`.
        first: async () => (await query.first()) as RecordRow | null,
        // SAFETY: `patch` names only this table's columns; the ORM returns the row or `null`.
        update: async (patch) => (await query.update(patch as never)) as RecordRow | null,
        // SAFETY: the ORM returns the deleted row, or `null`.
        delete: async () => (await query.delete()) as RecordRow | null,
      };
    },
    // SAFETY: `row` holds this table's required columns (see above); the ORM returns the row.
    create: async (row) => (await orm.create(row as never)) as RecordRow,
  };
}

/** One store call that stamps `updatedAt` with the Effect clock's time. */
const stamped = <A>(operation: string, call: (now: Date) => Promise<A>) =>
  Effect.flatMap(DateTime.nowAsDate, (now) => storeCall(operation, () => call(now)));

function recordTx(tx: DbTx): RecordTx {
  const orm = tx.orm.public;

  const tables: Record<RecordTable, Collection> = {
    company: collection(orm.Company),
    contact: collection(orm.Contact),
    deal: collection(orm.Deal),
    activity: collection(orm.Activity),
  };

  const dealContacts = collection(orm.DealContact);

  return {
    companyProfiles: (workspaceId) =>
      storeCall("records.companyProfiles", () =>
        orm.Company.where({ workspaceId })
          .select("id", "industry", "employeeCount", "country", "city")
          .all(),
      ),
    renameIndustry: (workspaceId, previous, next) =>
      stamped("records.renameIndustry", async (now) => {
        await orm.Company.where({ workspaceId, industry: previous }).updateAndCount({
          industry: next,
          updatedAt: now,
        });
      }),
    profileRules: (workspaceId) =>
      storeCall(
        "records.profileRules",
        async () =>
          (await orm.WorkspaceSetting.where({ workspaceId }).first())?.companyFieldRules ?? null,
      ),
    canManageProfile: (workspaceId, userId) =>
      storeCall("records.canManageProfile", async () => {
        const member = await orm.Member.where({ organizationId: workspaceId, userId }).first();

        return member?.role === "owner" || member?.role === "admin";
      }),
    saveProfileRules: (workspaceId, companyFieldRules) =>
      stamped("records.saveProfileRules", async (now) => {
        await orm.WorkspaceSetting.upsert({
          create: { workspaceId, companyFieldRules },
          update: { companyFieldRules, updatedAt: now },
        });
      }),
    isMember: (workspaceId, userId) =>
      storeCall(
        "records.isMember",
        async () =>
          (await orm.Member.where({ organizationId: workspaceId, userId }).first()) !== null,
      ),
    exists: (table, id) =>
      storeCall("records.exists", async () => (await tables[table].where({ id }).first()) !== null),
    get: (table, workspaceId, id) =>
      storeCall("records.get", () => tables[table].where({ id, workspaceId }).first()),
    insert: (table, row) =>
      storeCall("records.insert", async () => {
        await tables[table].create({ ...row });
      }),
    update: (table, workspaceId, id, patch) =>
      stamped(
        "records.update",
        async (now) =>
          (await tables[table].where({ id, workspaceId }).update({ ...patch, updatedAt: now })) !==
          null,
      ),
    remove: (table, workspaceId, id) =>
      storeCall(
        "records.remove",
        async () => (await tables[table].where({ id, workspaceId }).delete()) !== null,
      ),
    contactsAt: (workspaceId, companyId) =>
      storeCall("records.contactsAt", () => orm.Contact.where({ workspaceId, companyId }).all()),
    contactCandidates: (workspaceId, { email, linkedinHandle, companyId }) =>
      storeCall("records.contactCandidates", async () => {
        const found = new Map<string, RecordRow>();

        const add = (rows: readonly RecordRow[]) => {
          for (const row of rows) found.set(String(row["id"]), row);
        };

        // Stored emails are lower case (`optionalEmail`).
        if (email) add(await orm.Contact.where({ workspaceId, email }).all());

        if (linkedinHandle) {
          // A wide net (`_` and a longer handle also match); the caller compares handles exactly.
          add(
            await orm.Contact.where({ workspaceId })
              .where((contact) => contact.linkedinUrl.ilike(`%linkedin.com/in/${linkedinHandle}%`))
              .all(),
          );
        }

        if (companyId) add(await orm.Contact.where({ workspaceId, companyId }).all());

        return [...found.values()];
      }),
    lock: (key) =>
      storeCall("records.lock", async () => {
        await tx.query(
          tx.raw
            .sql`SELECT 1 AS locked FROM (SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))) AS held`
            .returnsRow({ locked: "pg/int4@1" })
            .build(),
        );
      }),
    putDealContact: (row) =>
      storeCall("records.putDealContact", async () => {
        const key = { dealId: row.dealId, contactId: row.contactId, workspaceId: row.workspaceId };

        if ((await dealContacts.where(key).first()) === null) {
          await dealContacts.create({ ...row });
        } else {
          await dealContacts.where(key).update({ role: row.role });
        }
      }),
    removeDealContact: (workspaceId, dealId, contactId) =>
      storeCall(
        "records.removeDealContact",
        async () =>
          (await dealContacts.where({ workspaceId, dealId, contactId }).delete()) !== null,
      ),
    event: (event) =>
      storeCall("records.event", () =>
        insertEventIn(tx, outboxRow(event, createId(ID_PREFIXES.workflow_event))),
      ),
  };
}

/** The Prisma 8 store: ORM writes plus `pg_current_xact_id()` in the same transaction. */
export function prismaRecordStore(db: Db, pool: Pool): RecordStoreService {
  return {
    isMember: (workspaceId, userId) =>
      storeCall(
        "records.isMember",
        async () =>
          (await db.orm.public.Member.where({ organizationId: workspaceId, userId }).first()) !==
          null,
      ),
    transact: (fn) => transact(db, "records.transact", (tx) => fn(recordTx(tx))),
    workspacesWithoutProfileRules: () =>
      storeCall("records.workspacesWithoutProfileRules", async () => {
        const { rows } = await pool.query<{ workspace_id: string }>(
          `SELECT DISTINCT c.workspace_id FROM company c LEFT JOIN workspace_setting s ON s.workspace_id=c.workspace_id WHERE s.company_field_rules IS NULL AND (c.country IS NOT NULL OR c.city IS NOT NULL OR c.employee_count IS NOT NULL OR c.industry IS NOT NULL)`,
        );

        return rows.map((row) => row.workspace_id);
      }),
    companiesWithoutLogo: (limit) =>
      storeCall("records.companiesWithoutLogo", async () => {
        const { rows } = await pool.query<{ id: string; workspace_id: string; domain: string }>(
          "SELECT id, workspace_id, domain FROM company WHERE domain IS NOT NULL AND icon_url IS NULL AND archived_at IS NULL ORDER BY created_at DESC LIMIT $1",
          [limit],
        );

        return rows.map((row) => ({
          id: row.id,
          workspaceId: row.workspace_id,
          domain: row.domain,
        }));
      }),
  };
}
