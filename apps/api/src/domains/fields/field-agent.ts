/** Values on records: a member's edit, and what the agent reads, fills and sets. */
import { Invalid, NotFound } from "@comp/core/api";
import { type FieldDefinitionRow, FieldStore, type FieldTx } from "./fields-store.ts";
import { isFieldEntity, isFieldId, isFieldOptionId } from "@comp/core/fields";
import { Effect } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import { type Actor, verifiedWorkspace } from "../records/record-writes.ts";
import {
  byPosition,
  describeField,
  fieldWrite,
  missing,
  rejected,
  writeValue,
} from "./field-values.ts";
import type { AgentSetInput, PutValueInput } from "./fields.ts";

export const makeValueWrites = Effect.gen(function* () {
  const store = yield* FieldStore;

  const putValue = Effect.fn("Fields.putValue")(function* (actor: Actor, input: PutValueInput) {
    if (!isFieldId(input.field_id)) return yield* new NotFound({ message: "Field not found" });

    return yield* fieldWrite(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: FieldTx) {
        const field = yield* tx.definition(workspaceId, input.field_id);

        if (!field) return yield* missing("Field");

        yield* writeValue(tx, workspaceId, field, input, "member", false);
      }),
    );
  }, dieOnStoreError);

  const fillTarget = Effect.fn("Fields.fillTarget")(function* (
    actor: Actor,
    fieldId: string,
    refill: boolean,
  ) {
    if (!isFieldId(fieldId)) return yield* new NotFound({ message: "Field not found" });

    return yield* store.read(
      Effect.fnUntraced(function* (tx: FieldTx) {
        const workspaceId = yield* verifiedWorkspace(tx.isMember, actor);
        const field = yield* tx.definition(workspaceId, fieldId);

        if (!field || field.archivedAt) return yield* missing("Field");

        if (!field.agentFilled) return yield* rejected("Let your agents fill this field first");

        // The fill-field run skips a field with no brief, so it would fill nothing.
        if (!field.agentBrief?.trim()) {
          return yield* rejected(
            "Write a brief for this field first, so the agent knows what to fill",
          );
        }

        const count = yield* tx.fillCount(workspaceId, field, refill);

        return { id: field.id, entity: field.entity, label: field.label, count };
      }),
    );
  }, dieOnStoreError);

  const agentList = Effect.fn("Fields.agentList")(function* (
    actor: Actor,
    entity: string,
    recordId?: string,
  ) {
    if (!isFieldEntity(entity))
      return yield* new Invalid({ message: "Pass company, contact or deal" });

    return yield* store.read(
      Effect.fnUntraced(function* (tx: FieldTx) {
        const workspaceId = yield* verifiedWorkspace(tx.isMember, actor);

        const definitions = byPosition(
          (yield* tx.definitions(workspaceId, entity)).filter((field) => !field.archivedAt),
        );

        // One read for every select's options and one for the record's values, however many
        // fields there are.
        const [options, values] = yield* Effect.all(
          [
            tx.optionsOf(
              workspaceId,
              definitions.filter((field) => field.type === "select").map((field) => field.id),
            ),
            recordId
              ? tx.valuesOf(
                  workspaceId,
                  recordId,
                  definitions.map((field) => field.id),
                )
              : Effect.succeed([]),
          ],
          { concurrency: "unbounded" },
        );

        const optionsOf = Map.groupBy(options, (option) => option.fieldId);
        const valueOf = new Map(values.map((value) => [value.fieldId, value]));

        return definitions.map((field) =>
          describeField(field, optionsOf.get(field.id) ?? [], valueOf.get(field.id) ?? null),
        );
      }),
    );
  }, dieOnStoreError);

  const agentSet = Effect.fn("Fields.agentSet")(function* (actor: Actor, input: AgentSetInput) {
    return yield* fieldWrite(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: FieldTx) {
        let field: FieldDefinitionRow | null = null;

        if (isFieldId(input.field)) {
          field = yield* tx.definition(workspaceId, input.field);
        } else if (input.entity && isFieldEntity(input.entity)) {
          field =
            (yield* tx.definitions(workspaceId, input.entity)).find(
              (row) => row.key === input.field.trim() && !row.archivedAt,
            ) ?? null;
        } else {
          return yield* rejected("Pass the field's id, or its key with the entity");
        }

        if (!field) return yield* missing("Field");

        let value = input.value;

        // Selects take a label too: the agent reads labels from comp__list_fields.
        if (field.type === "select" && value !== null && !isFieldOptionId(String(value).trim())) {
          const wanted = String(value).trim().toLowerCase();

          const option = (yield* tx.options(workspaceId, field.id)).find(
            (row) => !row.archivedAt && row.label.toLowerCase() === wanted,
          );

          if (!option && wanted) {
            return yield* rejected(`${field.label}: "${value}" is not one of its options`);
          }

          value = option?.id ?? null;
        }

        yield* writeValue(
          tx,
          workspaceId,
          field,
          { field_id: field.id, record_id: input.record_id, value },
          "agent",
          input.replace_member_value ?? false,
        );
      }),
    );
  }, dieOnStoreError);

  return { putValue, fillTarget, agentList, agentSet };
});
