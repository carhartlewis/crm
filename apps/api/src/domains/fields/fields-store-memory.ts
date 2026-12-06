import type { FieldEntity } from "@comp/core/fields";
import { Effect, Semaphore } from "effect";
import type {
  FieldDefinitionRow,
  FieldOptionRow,
  FieldStoreService,
  FieldTx,
  FieldValueRow,
} from "./fields-store.ts";

interface Tables {
  definitions: Map<string, FieldDefinitionRow>;
  options: Map<string, FieldOptionRow>;
  values: Map<string, FieldValueRow>;
}

/** The row when it belongs to the workspace, else `null`. */
const scoped = <R extends { workspaceId: string }>(row: R | undefined, workspaceId: string) =>
  row && row.workspaceId === workspaceId ? row : null;

const copy = (tables: Tables): Tables => ({
  definitions: new Map(tables.definitions),
  options: new Map(tables.options),
  values: new Map(tables.values),
});

/**
 * In-memory `FieldStore` for tests: members are `workspaceId:userId` pairs, records are
 * `entity:workspaceId:id` triples, txids count up, and a transaction whose effect fails leaves the
 * rows unchanged.
 */
export function createMemoryFieldStore(options: {
  readonly members: Iterable<string>;
  readonly records?: Iterable<string>;
}) {
  const members = new Set(options.members);
  const records = new Set(options.records ?? []);
  const archived = new Set<string>();
  let tables: Tables = { definitions: new Map(), options: new Map(), values: new Map() };
  const permit = Semaphore.makeUnsafe(1);
  let txid = 2000;
  /** Calls of the reads `comp__list_fields` makes, by name: each is one query in Postgres. */
  const calls = new Map<string, number>();
  const seen = (read: string) => calls.set(read, (calls.get(read) ?? 0) + 1);

  const txOn = (draft: Tables): FieldTx => {
    // A select value whose option is archived or gone reads as empty, as in Postgres.
    const liveOption = (id: string) => {
      const option = draft.options.get(id);

      return option !== undefined && !option.archivedAt;
    };

    return {
      isMember: (workspaceId, userId) =>
        Effect.sync(() => {
          seen("isMember");

          return members.has(`${workspaceId}:${userId}`);
        }),
      recordExists: (entity: FieldEntity, workspaceId, id) =>
        Effect.sync(() => records.has(`${entity}:${workspaceId}:${id}`)),
      idTaken: (table, id) =>
        Effect.sync(() =>
          (table === "definition"
            ? draft.definitions
            : table === "option"
              ? draft.options
              : draft.values
          ).has(id),
        ),
      definition: (workspaceId, id) =>
        Effect.sync(() => scoped(draft.definitions.get(id), workspaceId)),
      definitions: (workspaceId, entity) =>
        Effect.sync(() => {
          seen("definitions");

          return [...draft.definitions.values()].filter(
            (row) => row.workspaceId === workspaceId && row.entity === entity,
          );
        }),
      insertDefinition: (row) =>
        Effect.sync(() => {
          draft.definitions.set(row.id, row);
        }),
      updateDefinition: (workspaceId, id, patch) =>
        Effect.sync(() => {
          const row = scoped(draft.definitions.get(id), workspaceId);

          if (!row) return false;

          draft.definitions.set(id, { ...row, ...patch });

          return true;
        }),
      option: (workspaceId, id) => Effect.sync(() => scoped(draft.options.get(id), workspaceId)),
      options: (workspaceId, fieldId) =>
        Effect.sync(() => {
          seen("options");

          return [...draft.options.values()].filter(
            (row) => row.workspaceId === workspaceId && row.fieldId === fieldId,
          );
        }),
      optionsOf: (workspaceId, fieldIds) =>
        Effect.sync(() => {
          seen("optionsOf");

          return [...draft.options.values()].filter(
            (row) => row.workspaceId === workspaceId && fieldIds.includes(row.fieldId),
          );
        }),
      insertOption: (row) =>
        Effect.sync(() => {
          draft.options.set(row.id, row);
        }),
      updateOption: (workspaceId, id, patch) =>
        Effect.sync(() => {
          const row = scoped(draft.options.get(id), workspaceId);

          if (!row) return false;

          draft.options.set(id, { ...row, ...patch });

          return true;
        }),
      value: (workspaceId, fieldId, recordId) =>
        Effect.sync(() => {
          seen("value");

          return (
            [...draft.values.values()].find(
              (row) =>
                row.workspaceId === workspaceId &&
                row.fieldId === fieldId &&
                row.recordId === recordId,
            ) ?? null
          );
        }),
      valuesOf: (workspaceId, recordId, fieldIds) =>
        Effect.sync(() => {
          seen("valuesOf");

          return [...draft.values.values()].filter(
            (row) =>
              row.workspaceId === workspaceId &&
              row.recordId === recordId &&
              fieldIds.includes(row.fieldId),
          );
        }),
      insertValue: (row) =>
        Effect.sync(() => {
          draft.values.set(row.id, row);
        }),
      updateValue: (workspaceId, id, patch) =>
        Effect.sync(() => {
          const row = scoped(draft.values.get(id), workspaceId);

          if (row) draft.values.set(id, { ...row, ...patch });
        }),
      removeValue: (workspaceId, id) =>
        Effect.sync(() => {
          if (scoped(draft.values.get(id), workspaceId)) draft.values.delete(id);
        }),
      fillCount: (workspaceId, field, refill) =>
        Effect.sync(
          () =>
            [...records].filter((key) => {
              const [entity, ws, id] = key.split(":");

              if (entity !== field.entity || ws !== workspaceId || archived.has(key)) return false;

              const value = [...draft.values.values()].find(
                (row) => row.fieldId === field.id && row.recordId === id,
              );

              const filled =
                value !== undefined &&
                ((value.text !== null && value.text !== "") ||
                  value.number !== null ||
                  value.date !== null ||
                  value.bool !== null ||
                  (value.optionId !== null && liveOption(value.optionId)) ||
                  value.userId !== null);

              return !filled || (refill && value?.setBy === "agent");
            }).length,
        ),
    };
  };

  const store: FieldStoreService = {
    transact: (fn) =>
      permit.withPermits(1)(
        Effect.gen(function* () {
          const draft = copy(tables);
          const result = yield* fn(txOn(draft));

          tables = draft;
          txid += 1;

          return { result, txid };
        }),
      ),
    read: (fn) => Effect.suspend(() => fn(txOn(copy(tables)))),
  };

  return {
    store,
    definitions: () => tables.definitions,
    options: () => tables.options,
    values: () => tables.values,
    /** How many times each store method was called, and a reset for the next count. */
    calls: () => Object.fromEntries(calls),
    resetCalls: () => calls.clear(),
    addRecord: (entity: FieldEntity, workspaceId: string, id: string) => {
      records.add(`${entity}:${workspaceId}:${id}`);
    },
    /** Archives a record: "Fill the rest" leaves it out. */
    archiveRecord: (entity: FieldEntity, workspaceId: string, id: string) => {
      archived.add(`${entity}:${workspaceId}:${id}`);
    },
  };
}
