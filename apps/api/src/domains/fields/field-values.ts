/** Shared parts of the field writes: one write's transaction, value rules and the agent's view. */
import { Invalid, NotFound } from "@comp/core/api";
import {
  isFieldEntity,
  isFieldType,
  isFieldValueId,
  normalizeFieldValue,
  readFieldValue,
  type StoredValue,
  type ValueSetter,
} from "@comp/core/fields";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect } from "effect";
import type { StoreError } from "../../platform/failures.ts";
import { type Actor, type TxId, verifiedWorkspace } from "../records/record-writes.ts";
import type { AgentField, PutValueInput } from "./fields.ts";
import type {
  DefinitionPatch,
  FieldDefinitionRow,
  FieldOptionRow,
  FieldStoreService,
  FieldTx,
  FieldValueRow,
  ValuePatch,
} from "./fields-store.ts";

/** One write: membership check, `apply` and the txid in one transaction. */
export const fieldWrite = <E>(
  store: FieldStoreService,
  actor: Actor,
  apply: (workspaceId: string, tx: FieldTx) => Effect.Effect<void, E | StoreError>,
) =>
  store
    .transact((tx) =>
      Effect.flatMap(verifiedWorkspace(tx.isMember, actor), (workspaceId) =>
        apply(workspaceId, tx),
      ),
    )
    .pipe(Effect.map(({ txid }): TxId => ({ txid })));

export const rejected = (message: string) => new Invalid({ message });

export const missing = (kind: string) => new NotFound({ message: `${kind} not found` });

/** Just the archive stamp of a definition or option patch. */
type ArchivePatch = Pick<DefinitionPatch, "archivedAt">;

/** `archived: true` stamps `now`, `false` clears it, absent leaves it. */
export function archivedAt(archived: boolean | undefined, now: Date): ArchivePatch {
  const patch: ArchivePatch = {};

  if (archived !== undefined) patch.archivedAt = archived ? now : null;

  return patch;
}

/** The ORM's value columns for a stored value (the others cleared). */
function valuePatch(stored: StoredValue, setBy: ValueSetter): ValuePatch {
  return {
    text: stored.column === "text" ? stored.value : null,
    number: stored.column === "number" ? stored.value : null,
    date: stored.column === "date" ? stored.value : null,
    bool: stored.column === "bool" ? stored.value : null,
    optionId: stored.column === "option_id" ? stored.value : null,
    userId: stored.column === "user_id" ? stored.value : null,
    setBy,
  };
}

export const nextPosition = (rows: readonly { position: number }[]) =>
  rows.reduce((max, row) => Math.max(max, row.position + 1), 0);

export const byPosition = <R extends { position: number; label: string }>(rows: readonly R[]) =>
  rows.toSorted(
    (left, right) => left.position - right.position || left.label.localeCompare(right.label),
  );

/** A select field of the workspace; fails when it is missing or not a select. */
export const selectField = Effect.fnUntraced(function* (
  tx: FieldTx,
  workspaceId: string,
  fieldId: string,
) {
  const field = yield* tx.definition(workspaceId, fieldId);

  if (!field) return yield* missing("Field");

  if (field.type !== "select") return yield* rejected("Only select fields have options");

  return field;
});

/**
 * Writes one value inside a transaction: the field and record belong to the workspace and the
 * field's entity, select values are the field's options, member values are members.
 */
export const writeValue = Effect.fnUntraced(function* (
  tx: FieldTx,
  workspaceId: string,
  field: FieldDefinitionRow,
  input: PutValueInput,
  setBy: ValueSetter,
  replaceMember: boolean,
) {
  if (field.archivedAt) return yield* rejected("That field is archived");

  if (setBy === "agent" && !field.agentFilled) {
    return yield* rejected(`${field.label} is filled by members only`);
  }

  if (!isFieldEntity(field.entity) || !isFieldType(field.type)) {
    return yield* rejected("That field can't hold values");
  }

  if (!(yield* tx.recordExists(field.entity, workspaceId, input.record_id))) {
    return yield* rejected(`That ${field.entity} is not in this workspace`);
  }

  const normalized = normalizeFieldValue(field.type, input.value);

  if (!normalized.ok) return yield* rejected(`${field.label}: ${normalized.message}`);

  const stored = normalized.value;

  if (stored?.column === "option_id") {
    const option = yield* tx.option(workspaceId, stored.value);

    if (!option || option.fieldId !== field.id || option.archivedAt) {
      return yield* rejected(`${field.label}: choose one of its options`);
    }
  }

  if (stored?.column === "user_id" && !(yield* tx.isMember(workspaceId, stored.value))) {
    return yield* rejected(`${field.label}: choose a member of this workspace`);
  }

  const existing = yield* tx.value(workspaceId, field.id, input.record_id);

  if (setBy === "agent" && existing?.setBy === "member" && !replaceMember) {
    return yield* rejected(
      `A member set ${field.label}. Replace it only when they ask, with replace_member_value.`,
    );
  }

  if (stored === null) {
    if (field.required) return yield* rejected(`${field.label} is required`);

    if (existing) yield* tx.removeValue(workspaceId, existing.id);

    return;
  }

  if (existing) {
    yield* tx.updateValue(workspaceId, existing.id, valuePatch(stored, setBy));

    return;
  }

  const id =
    input.id && isFieldValueId(input.id) && !(yield* tx.idTaken("value", input.id))
      ? input.id
      : createId(ID_PREFIXES.field_value);

  yield* tx.insertValue({
    id,
    workspaceId,
    fieldId: field.id,
    recordId: input.record_id,
    ...valuePatch(stored, setBy),
  });
});

/** A field as the agent reads it, with its options and a record's value when one is given. */
export function describeField(
  field: FieldDefinitionRow,
  fieldOptions: readonly FieldOptionRow[],
  value: FieldValueRow | null,
): AgentField {
  const options =
    field.type === "select" ? byPosition(fieldOptions).filter((option) => !option.archivedAt) : [];

  const raw = value
    ? readFieldValue(field.type, {
        text: value.text,
        number: value.number,
        date: value.date,
        bool: value.bool,
        option_id: value.optionId,
        user_id: value.userId,
      })
    : null;

  // A select's value reads as its option's label, the words the agent passes back.
  const shown =
    field.type === "select" && raw !== null
      ? (options.find((option) => option.id === String(raw))?.label ?? null)
      : raw;

  return {
    id: field.id,
    key: field.key,
    label: field.label,
    type: field.type,
    agentFilled: field.agentFilled,
    brief: field.agentBrief,
    required: field.required,
    options: options.map((option) => option.label),
    value: shown,
    setBy: value?.setBy ?? null,
  };
}
