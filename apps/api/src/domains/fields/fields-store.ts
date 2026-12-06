/**
 * The port for custom fields: definitions, select options and values (ADR 0062).
 * `fields-store-pg.ts` is the Postgres adapter and `fields-store-memory.ts` the in-memory one.
 */
import type { FieldEntity } from "@comp/core/fields";
import { Context, Effect, Layer } from "effect";
import { Database } from "../../platform/database.ts";
import type { StoreError } from "../../platform/failures.ts";
import { prismaFieldStore } from "./fields-store-pg.ts";

/** A field definition as the ORM names its fields. */
export interface FieldDefinitionRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly entity: string;
  readonly key: string;
  readonly label: string;
  readonly type: string;
  readonly agentFilled: boolean;
  readonly agentBrief: string | null;
  readonly required: boolean;
  readonly showOnSheet: boolean;
  readonly showOnTable: boolean;
  readonly showOnFilter: boolean;
  readonly position: number;
  readonly archivedAt: Date | null;
}

export interface FieldOptionRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly fieldId: string;
  readonly label: string;
  readonly position: number;
  readonly archivedAt: Date | null;
}

export interface FieldValueRow {
  readonly id: string;
  readonly workspaceId: string;
  readonly fieldId: string;
  readonly recordId: string;
  readonly text: string | null;
  readonly number: string | null;
  readonly date: string | null;
  readonly bool: boolean | null;
  readonly optionId: string | null;
  readonly userId: string | null;
  readonly setBy: string;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export type DefinitionPatch = Partial<
  Mutable<
    Pick<
      FieldDefinitionRow,
      | "label"
      | "agentFilled"
      | "agentBrief"
      | "required"
      | "showOnSheet"
      | "showOnTable"
      | "showOnFilter"
      | "position"
      | "archivedAt"
    >
  >
>;

export type OptionPatch = Partial<
  Mutable<Pick<FieldOptionRow, "label" | "position" | "archivedAt">>
>;

export type ValuePatch = Omit<FieldValueRow, "id" | "workspaceId" | "fieldId" | "recordId">;

type Call<A> = Effect.Effect<A, StoreError>;

/** Field operations inside one transaction. Every read and write is scoped by workspace. */
export interface FieldTx {
  readonly isMember: (workspaceId: string, userId: string) => Call<boolean>;
  /** Whether the company, contact or deal is in the workspace. */
  readonly recordExists: (entity: FieldEntity, workspaceId: string, id: string) => Call<boolean>;
  /** Whether any definition, option or value has this id, in any workspace. */
  readonly idTaken: (table: "definition" | "option" | "value", id: string) => Call<boolean>;
  readonly definition: (workspaceId: string, id: string) => Call<FieldDefinitionRow | null>;
  /** An entity's definitions, archived ones included, in no set order. */
  readonly definitions: (
    workspaceId: string,
    entity: string,
  ) => Call<readonly FieldDefinitionRow[]>;
  readonly insertDefinition: (row: FieldDefinitionRow) => Call<void>;
  readonly updateDefinition: (
    workspaceId: string,
    id: string,
    patch: DefinitionPatch,
  ) => Call<boolean>;
  readonly option: (workspaceId: string, id: string) => Call<FieldOptionRow | null>;
  readonly options: (workspaceId: string, fieldId: string) => Call<readonly FieldOptionRow[]>;
  /** The options of several fields in one read, archived ones included, in no set order. */
  readonly optionsOf: (
    workspaceId: string,
    fieldIds: readonly string[],
  ) => Call<readonly FieldOptionRow[]>;
  readonly insertOption: (row: FieldOptionRow) => Call<void>;
  readonly updateOption: (workspaceId: string, id: string, patch: OptionPatch) => Call<boolean>;
  readonly value: (
    workspaceId: string,
    fieldId: string,
    recordId: string,
  ) => Call<FieldValueRow | null>;
  /** One record's values for several fields in one read, in no set order. */
  readonly valuesOf: (
    workspaceId: string,
    recordId: string,
    fieldIds: readonly string[],
  ) => Call<readonly FieldValueRow[]>;
  readonly insertValue: (row: FieldValueRow) => Call<void>;
  readonly updateValue: (workspaceId: string, id: string, patch: ValuePatch) => Call<void>;
  readonly removeValue: (workspaceId: string, id: string) => Call<void>;
  /**
   * "Fill the rest"'s count (spec 9.1): the entity's records that are not archived and have no
   * value for the field (an empty text counts as none); with `refill`, also those whose value an
   * agent set.
   */
  readonly fillCount: (
    workspaceId: string,
    field: FieldDefinitionRow,
    refill: boolean,
  ) => Call<number>;
}

export interface FieldStoreService {
  /** Runs the effect `fn` makes in one transaction; a failure rolls it back. */
  readonly transact: <A, E, R>(
    fn: (tx: FieldTx) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<{ readonly result: A; readonly txid: number }, E | StoreError, R>;
  /** Reads outside a write, for the agent's field list. */
  readonly read: <A, E, R>(
    fn: (tx: FieldTx) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | StoreError, R>;
}

export class FieldStore extends Context.Service<FieldStore, FieldStoreService>()(
  "@comp/api/fields/FieldStore",
) {
  /** The Prisma 8 adapter. */
  static readonly layer = Layer.effect(
    FieldStore,
    Effect.gen(function* () {
      return prismaFieldStore(yield* Database);
    }),
  );
}
