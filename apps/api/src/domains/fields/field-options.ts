/** The select option writes of `Fields`: create, update and reorder a field's options. */
import { Invalid, NotFound } from "@comp/core/api";
import { isFieldId, isFieldOptionId, normalizeOptionLabel } from "@comp/core/fields";
import { DateTime, Effect } from "effect";
import { dieOnStoreError } from "../../platform/failures.ts";
import type { Actor } from "../records/record-writes.ts";
import {
  archivedAt,
  fieldWrite,
  missing,
  nextPosition,
  rejected,
  selectField,
} from "./field-values.ts";
import { FieldStore, type FieldTx, type OptionPatch } from "./fields-store.ts";

export const makeOptionWrites = Effect.gen(function* () {
  const store = yield* FieldStore;

  const createOption = Effect.fn("Fields.createOption")(function* (
    actor: Actor,
    fieldId: string,
    input: { readonly id: string; readonly label: string },
  ) {
    if (!isFieldId(fieldId)) return yield* new NotFound({ message: "Field not found" });

    if (!isFieldOptionId(input.id)) {
      return yield* new Invalid({ message: "That option id is not valid" });
    }

    const label = normalizeOptionLabel(input.label);

    if (!label.ok) return yield* new Invalid({ message: label.message });

    return yield* fieldWrite(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: FieldTx) {
        yield* selectField(tx, workspaceId, fieldId);

        if (yield* tx.idTaken("option", input.id)) {
          return yield* rejected("An option with this id already exists");
        }

        const options = yield* tx.options(workspaceId, fieldId);

        if (
          options.some(
            (option) =>
              !option.archivedAt && option.label.toLowerCase() === label.value.toLowerCase(),
          )
        ) {
          return yield* rejected(`"${label.value}" is already an option`);
        }

        yield* tx.insertOption({
          id: input.id,
          workspaceId,
          fieldId,
          label: label.value,
          position: nextPosition(options),
          archivedAt: null,
        });
      }),
    );
  }, dieOnStoreError);

  const updateOption = Effect.fn("Fields.updateOption")(function* (
    actor: Actor,
    fieldId: string,
    optionId: string,
    input: { readonly label?: string | undefined; readonly archived?: boolean | undefined },
  ) {
    if (!isFieldId(fieldId) || !isFieldOptionId(optionId)) {
      return yield* new NotFound({ message: "Option not found" });
    }

    const patch: OptionPatch = { ...archivedAt(input.archived, yield* DateTime.nowAsDate) };
    let label: string | undefined;

    if (input.label !== undefined) {
      const result = normalizeOptionLabel(input.label);

      if (!result.ok) return yield* new Invalid({ message: result.message });

      label = result.value;
    }

    return yield* fieldWrite(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: FieldTx) {
        const option = yield* tx.option(workspaceId, optionId);

        if (!option || option.fieldId !== fieldId) return yield* missing("Option");

        const siblings = yield* tx.options(workspaceId, fieldId);

        if (label !== undefined) {
          const clash = siblings.some(
            (other) =>
              other.id !== optionId &&
              !other.archivedAt &&
              other.label.toLowerCase() === label?.toLowerCase(),
          );

          if (clash) return yield* rejected(`"${label}" is already an option`);

          patch.label = label;
        }

        if (input.archived === false && option.archivedAt) patch.position = nextPosition(siblings);

        yield* tx.updateOption(workspaceId, optionId, patch);
      }),
    );
  }, dieOnStoreError);

  const reorderOptions = Effect.fn("Fields.reorderOptions")(function* (
    actor: Actor,
    fieldId: string,
    ids: readonly string[],
  ) {
    if (!isFieldId(fieldId)) return yield* new NotFound({ message: "Field not found" });

    if (new Set(ids).size !== ids.length) {
      return yield* new Invalid({ message: "An option is listed twice" });
    }

    return yield* fieldWrite(
      store,
      actor,
      Effect.fnUntraced(function* (workspaceId: string, tx: FieldTx) {
        yield* selectField(tx, workspaceId, fieldId);

        const options = new Map(
          (yield* tx.options(workspaceId, fieldId)).map((option) => [option.id, option]),
        );

        if (ids.some((id) => !options.has(id))) {
          return yield* rejected("That option is not on this field");
        }

        for (const [position, id] of ids.entries()) {
          yield* tx.updateOption(workspaceId, id, { position });
        }
      }),
    );
  }, dieOnStoreError);

  return { createOption, updateOption, reorderOptions };
});
