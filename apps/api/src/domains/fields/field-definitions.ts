/** The field definition writes of `Fields`: create, update and reorder. */
import { Invalid, NotFound } from "@comp/core/api";
import {
  type FieldEntity,
  fieldKey,
  isFieldEntity,
  isFieldId,
  isFieldOptionId,
  isFieldType,
  normalizeFieldBrief,
  normalizeFieldLabel,
  normalizeOptionLabels,
} from "@comp/core/fields";
import { DateTime, Effect } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import type { Actor } from "../records/record-writes.ts";
import { archivedAt, fieldWrite, missing, nextPosition, rejected } from "./field-values.ts";
import type { CreateFieldInput, UpdateFieldInput } from "./fields.ts";
import { type DefinitionPatch, FieldStore, type FieldTx } from "./fields-store.ts";

export const makeDefinitionWrites = Effect.gen(function* () {
  const store = yield* FieldStore;

  const create = Effect.fn("Fields.create")(function* (actor: Actor, input: CreateFieldInput) {
    if (!isFieldId(input.id)) return yield* new Invalid({ message: "That field id is not valid" });

    if (!isFieldEntity(input.entity)) {
      return yield* new Invalid({ message: "Fields belong to a company, contact or deal" });
    }

    if (!isFieldType(input.type)) return yield* new Invalid({ message: "Choose a field type" });

    const label = normalizeFieldLabel(input.label);

    if (!label.ok) return yield* new Invalid({ message: label.message });

    const brief = normalizeFieldBrief(input.agent_brief ?? null);

    if (!brief.ok) return yield* new Invalid({ message: brief.message });

    const options = input.options ?? [];

    const labels =
      input.type === "select" ? normalizeOptionLabels(options.map((o) => o.label)) : null;

    if (labels && !labels.ok) return yield* new Invalid({ message: labels.message });

    if (input.type !== "select" && options.length > 0) {
      return yield* new Invalid({ message: "Only select fields have options" });
    }

    if (options.some((option) => !isFieldOptionId(option.id))) {
      return yield* new Invalid({ message: "That option id is not valid" });
    }

    const entity: FieldEntity = input.entity;
    const type = input.type;

    return yield* fieldWrite(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: FieldTx) {
        if (yield* tx.idTaken("definition", input.id)) {
          return yield* rejected("A field with this id already exists");
        }

        const existing = yield* tx.definitions(workspaceId, entity);

        if (
          existing.some(
            (field) => !field.archivedAt && field.label.toLowerCase() === label.value.toLowerCase(),
          )
        ) {
          return yield* rejected(`There is already a field called ${label.value}`);
        }

        yield* tx.insertDefinition({
          id: input.id,
          workspaceId,
          entity,
          key: fieldKey(
            label.value,
            existing.map((field) => field.key),
          ),
          label: label.value,
          type,
          agentFilled: input.agent_filled ?? true,
          agentBrief: brief.value,
          required: input.required ?? false,
          showOnSheet: input.show_on_sheet ?? true,
          showOnTable: input.show_on_table ?? false,
          showOnFilter: input.show_on_filter ?? false,
          position: nextPosition(existing),
          archivedAt: null,
        });

        // Options keep the order given; blank ones were dropped by the rule above.
        const kept = options.filter((option) => option.label.trim() !== "");

        for (const [position, option] of kept.entries()) {
          if (yield* tx.idTaken("option", option.id)) {
            return yield* rejected("An option with this id already exists");
          }

          yield* tx.insertOption({
            id: option.id,
            workspaceId,
            fieldId: input.id,
            label: labels?.ok ? (labels.value[position] ?? option.label) : option.label,
            position,
            archivedAt: null,
          });
        }
      }),
    );
  }, dieOnStoreError);

  const update = Effect.fn("Fields.update")(function* (
    actor: Actor,
    id: string,
    input: UpdateFieldInput,
  ) {
    if (!isFieldId(id)) return yield* new NotFound({ message: "Field not found" });

    const patch: DefinitionPatch = archivedAt(input.archived, yield* DateTime.nowAsDate);

    if (input.agent_filled !== undefined) patch.agentFilled = input.agent_filled;

    if (input.required !== undefined) patch.required = input.required;

    if (input.show_on_sheet !== undefined) patch.showOnSheet = input.show_on_sheet;

    if (input.show_on_table !== undefined) patch.showOnTable = input.show_on_table;

    if (input.show_on_filter !== undefined) patch.showOnFilter = input.show_on_filter;

    let label: string | undefined;

    if (input.label !== undefined) {
      const result = normalizeFieldLabel(input.label);

      if (!result.ok) return yield* new Invalid({ message: result.message });

      label = result.value;
    }

    if (input.agent_brief !== undefined) {
      const brief = normalizeFieldBrief(input.agent_brief);

      if (!brief.ok) return yield* new Invalid({ message: brief.message });

      patch.agentBrief = brief.value;
    }

    return yield* fieldWrite(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: FieldTx) {
        const field = yield* tx.definition(workspaceId, id);

        if (!field) return yield* missing("Field");

        if (label !== undefined) {
          const clash = (yield* tx.definitions(workspaceId, field.entity)).some(
            (other) =>
              other.id !== id &&
              !other.archivedAt &&
              other.label.toLowerCase() === label?.toLowerCase(),
          );

          if (clash) return yield* rejected(`There is already a field called ${label}`);

          patch.label = label;
        }

        // A restored field goes to the end of the list.
        if (input.archived === false && field.archivedAt) {
          patch.position = nextPosition(yield* tx.definitions(workspaceId, field.entity));
        }

        yield* tx.updateDefinition(workspaceId, id, patch);
      }),
    );
  }, dieOnStoreError);

  const reorder = Effect.fn("Fields.reorder")(function* (
    actor: Actor,
    entity: string,
    ids: readonly string[],
  ) {
    if (!isFieldEntity(entity)) {
      return yield* new Invalid({ message: "Fields belong to a company, contact or deal" });
    }

    if (new Set(ids).size !== ids.length) {
      return yield* new Invalid({ message: "A field is listed twice" });
    }

    return yield* fieldWrite(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: FieldTx) {
        const fields = new Map(
          (yield* tx.definitions(workspaceId, entity)).map((field) => [field.id, field]),
        );

        if (ids.some((id) => !fields.has(id))) {
          return yield* rejected("That field is not in this list");
        }

        for (const [position, id] of ids.entries()) {
          if (fields.get(id)?.position !== position) {
            yield* tx.updateDefinition(workspaceId, id, { position });
          }
        }

        // Every write changes a row, so the txid reaches the shape even when nothing moved.
        const first = ids[0];

        if (first) yield* tx.updateDefinition(workspaceId, first, {});
      }),
    );
  }, dieOnStoreError);

  return { create, update, reorder };
});
