/** The Prisma 8 adapter of `FieldStore` (ADR 0062). */
import type { Db } from "@comp/core/db";
import { DateTime, Effect } from "effect";
import { storeCall } from "../../platform/failures.ts";
import { type DbTx, transact } from "../../platform/txid.ts";
import type {
  FieldDefinitionRow,
  FieldOptionRow,
  FieldStoreService,
  FieldTx,
  FieldValueRow,
} from "./fields-store.ts";

const toDefinition = (row: FieldDefinitionRow): FieldDefinitionRow => ({
  id: row.id,
  workspaceId: row.workspaceId,
  entity: row.entity,
  key: row.key,
  label: row.label,
  type: row.type,
  agentFilled: row.agentFilled,
  agentBrief: row.agentBrief,
  required: row.required,
  showOnSheet: row.showOnSheet,
  showOnTable: row.showOnTable,
  showOnFilter: row.showOnFilter,
  position: row.position,
  archivedAt: row.archivedAt,
});

const toOption = (row: FieldOptionRow): FieldOptionRow => ({
  id: row.id,
  workspaceId: row.workspaceId,
  fieldId: row.fieldId,
  label: row.label,
  position: row.position,
  archivedAt: row.archivedAt,
});

const toValue = (row: FieldValueRow): FieldValueRow => ({
  id: row.id,
  workspaceId: row.workspaceId,
  fieldId: row.fieldId,
  recordId: row.recordId,
  text: row.text,
  number: row.number,
  date: row.date,
  bool: row.bool,
  optionId: row.optionId,
  userId: row.userId,
  setBy: row.setBy,
});

/** One store call that stamps `updatedAt` with the Effect clock's time. */
const stamped = <A>(operation: string, call: (now: Date) => Promise<A>) =>
  Effect.flatMap(DateTime.nowAsDate, (now) => storeCall(operation, () => call(now)));

function fieldTx(tx: DbTx | Db): FieldTx {
  const orm = tx.orm.public;

  return {
    isMember: (workspaceId, userId) =>
      storeCall(
        "fields.isMember",
        async () =>
          (await orm.Member.where({ organizationId: workspaceId, userId }).first()) !== null,
      ),
    recordExists: (entity, workspaceId, id) =>
      storeCall("fields.recordExists", async () => {
        const filter = { id, workspaceId };

        if (entity === "company") return (await orm.Company.where(filter).first()) !== null;

        if (entity === "contact") return (await orm.Contact.where(filter).first()) !== null;

        return (await orm.Deal.where(filter).first()) !== null;
      }),
    idTaken: (table, id) =>
      storeCall("fields.idTaken", async () => {
        if (table === "definition") {
          return (await orm.FieldDefinition.where({ id }).first()) !== null;
        }

        if (table === "option") return (await orm.FieldOption.where({ id }).first()) !== null;

        return (await orm.FieldValue.where({ id }).first()) !== null;
      }),
    definition: (workspaceId, id) =>
      storeCall("fields.definition", async () => {
        const row = await orm.FieldDefinition.where({ id, workspaceId }).first();

        return row ? toDefinition(row) : null;
      }),
    definitions: (workspaceId, entity) =>
      storeCall("fields.definitions", async () =>
        (await orm.FieldDefinition.where({ workspaceId, entity }).all()).map(toDefinition),
      ),
    insertDefinition: (row) =>
      storeCall("fields.insertDefinition", async () => {
        await orm.FieldDefinition.create({ ...row });
      }),
    updateDefinition: (workspaceId, id, patch) =>
      stamped(
        "fields.updateDefinition",
        async (now) =>
          (await orm.FieldDefinition.where({ id, workspaceId }).update({
            ...patch,
            updatedAt: now,
          })) !== null,
      ),
    option: (workspaceId, id) =>
      storeCall("fields.option", async () => {
        const row = await orm.FieldOption.where({ id, workspaceId }).first();

        return row ? toOption(row) : null;
      }),
    options: (workspaceId, fieldId) =>
      storeCall("fields.options", async () =>
        (await orm.FieldOption.where({ workspaceId, fieldId }).all()).map(toOption),
      ),
    optionsOf: (workspaceId, fieldIds) =>
      fieldIds.length === 0
        ? Effect.succeed([])
        : storeCall("fields.optionsOf", async () =>
            (
              await orm.FieldOption.where({ workspaceId })
                .where((row) => row.fieldId.in([...fieldIds]))
                .all()
            ).map(toOption),
          ),
    insertOption: (row) =>
      storeCall("fields.insertOption", async () => {
        await orm.FieldOption.create({ ...row });
      }),
    updateOption: (workspaceId, id, patch) =>
      stamped(
        "fields.updateOption",
        async (now) =>
          (await orm.FieldOption.where({ id, workspaceId }).update({
            ...patch,
            updatedAt: now,
          })) !== null,
      ),
    value: (workspaceId, fieldId, recordId) =>
      storeCall("fields.value", async () => {
        const row = await orm.FieldValue.where({ workspaceId, fieldId, recordId }).first();

        return row ? toValue(row) : null;
      }),
    valuesOf: (workspaceId, recordId, fieldIds) =>
      fieldIds.length === 0
        ? Effect.succeed([])
        : storeCall("fields.valuesOf", async () =>
            (
              await orm.FieldValue.where({ workspaceId, recordId })
                .where((row) => row.fieldId.in([...fieldIds]))
                .all()
            ).map(toValue),
          ),
    insertValue: (row) =>
      storeCall("fields.insertValue", async () => {
        await orm.FieldValue.create({ ...row });
      }),
    updateValue: (workspaceId, id, patch) =>
      stamped("fields.updateValue", async (now) => {
        await orm.FieldValue.where({ id, workspaceId }).update({ ...patch, updatedAt: now });
      }),
    removeValue: (workspaceId, id) =>
      storeCall("fields.removeValue", async () => {
        await orm.FieldValue.where({ id, workspaceId }).delete();
      }),
    fillCount: (workspaceId, field, refill) =>
      storeCall("fields.fillCount", async () => {
        // A table name is not a parameter, so each entity has its own statement. A select value
        // whose option is archived reads as empty (as `comp__list_fields` shows it), so it counts.
        const query =
          field.entity === "company"
            ? tx.raw.sql`SELECT count(*)::text AS count FROM company r
                WHERE r.workspace_id = ${workspaceId} AND r.archived_at IS NULL AND NOT EXISTS (
                  SELECT 1 FROM field_value v WHERE v.field_id = ${field.id} AND v.record_id = r.id
                    AND (v.text <> '' OR v.number IS NOT NULL OR v.date IS NOT NULL
                      OR v.bool IS NOT NULL OR v.user_id IS NOT NULL
                      OR EXISTS (SELECT 1 FROM field_option o WHERE o.id = v.option_id AND o.archived_at IS NULL))
                    AND NOT (${refill} AND v.set_by = 'agent'))`
            : field.entity === "contact"
              ? tx.raw.sql`SELECT count(*)::text AS count FROM contact r
                  WHERE r.workspace_id = ${workspaceId} AND r.archived_at IS NULL AND NOT EXISTS (
                    SELECT 1 FROM field_value v WHERE v.field_id = ${field.id} AND v.record_id = r.id
                      AND (v.text <> '' OR v.number IS NOT NULL OR v.date IS NOT NULL
                        OR v.bool IS NOT NULL OR v.user_id IS NOT NULL
                      OR EXISTS (SELECT 1 FROM field_option o WHERE o.id = v.option_id AND o.archived_at IS NULL))
                      AND NOT (${refill} AND v.set_by = 'agent'))`
              : tx.raw.sql`SELECT count(*)::text AS count FROM deal r
                  WHERE r.workspace_id = ${workspaceId} AND r.archived_at IS NULL AND NOT EXISTS (
                    SELECT 1 FROM field_value v WHERE v.field_id = ${field.id} AND v.record_id = r.id
                      AND (v.text <> '' OR v.number IS NOT NULL OR v.date IS NOT NULL
                        OR v.bool IS NOT NULL OR v.user_id IS NOT NULL
                      OR EXISTS (SELECT 1 FROM field_option o WHERE o.id = v.option_id AND o.archived_at IS NULL))
                      AND NOT (${refill} AND v.set_by = 'agent'))`;

        const [row] = await tx.query(query.returnsRow({ count: "pg/text@1" }).build());

        return Number(row?.count ?? 0);
      }),
  };
}

/** The Prisma 8 store: ORM writes plus `pg_current_xact_id()` in the same transaction. */
export function prismaFieldStore(db: Db): FieldStoreService {
  return {
    transact: (fn) => transact(db, "fields.transact", (tx) => fn(fieldTx(tx))),
    read: (fn) => fn(fieldTx(db)),
  };
}
