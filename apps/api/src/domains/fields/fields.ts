/**
 * Custom fields on companies, contacts and deals (spec 9): definitions, select options and the
 * values members and agents set. Every write checks the caller's workspace, runs in one
 * transaction and returns its txid.
 */
import type { Invalid, NoActiveWorkspace, NotFound } from "@comp/core/api";
import type { FieldInput } from "@comp/core/fields";
import { Context, Effect, Layer } from "effect";
import type { Actor, TxId } from "../records/record-writes.ts";
import { makeValueWrites } from "./field-agent.ts";
import { makeDefinitionWrites } from "./field-definitions.ts";
import { makeOptionWrites } from "./field-options.ts";

type Write<E = never> = Effect.Effect<TxId, NoActiveWorkspace | Invalid | E>;

export interface FillTarget {
  readonly id: string;
  readonly entity: string;
  readonly label: string;
  /** Records "Fill the rest" would fill: no value, or with `refill` an agent's value. */
  readonly count: number;
}

export interface CreateFieldInput {
  readonly id: string;
  readonly entity: string;
  readonly label: string;
  readonly type: string;
  readonly agent_filled?: boolean | undefined;
  readonly agent_brief?: string | null | undefined;
  readonly required?: boolean | undefined;
  readonly show_on_sheet?: boolean | undefined;
  readonly show_on_table?: boolean | undefined;
  readonly show_on_filter?: boolean | undefined;
  readonly options?: readonly { readonly id: string; readonly label: string }[] | undefined;
}

export interface UpdateFieldInput {
  readonly label?: string | undefined;
  readonly agent_filled?: boolean | undefined;
  readonly agent_brief?: string | null | undefined;
  readonly required?: boolean | undefined;
  readonly show_on_sheet?: boolean | undefined;
  readonly show_on_table?: boolean | undefined;
  readonly show_on_filter?: boolean | undefined;
  readonly archived?: boolean | undefined;
}

export interface PutValueInput {
  readonly id?: string | undefined;
  readonly field_id: string;
  readonly record_id: string;
  readonly value: FieldInput;
}

/** A field as the agent reads it (`comp__list_fields`). */
export interface AgentField {
  readonly id: string;
  readonly key: string;
  readonly label: string;
  readonly type: string;
  readonly agentFilled: boolean;
  readonly brief: string | null;
  readonly required: boolean;
  /** A select field's live option labels; empty for other types. */
  readonly options: readonly string[];
  /** With a record: its current value (an option's label for selects) and who set it. */
  readonly value: string | boolean | null;
  readonly setBy: string | null;
}

export interface AgentSetInput {
  readonly entity?: string | undefined;
  /** The field's key (with `entity`) or its id. */
  readonly field: string;
  readonly record_id: string;
  /** Select fields take an option's label or id. */
  readonly value: FieldInput;
  /** Replace a value a member set; only when the member asked for it. */
  readonly replace_member_value?: boolean | undefined;
}

export interface FieldsService {
  readonly create: (actor: Actor, input: CreateFieldInput) => Write;
  readonly update: (actor: Actor, id: string, input: UpdateFieldInput) => Write<NotFound>;
  readonly reorder: (actor: Actor, entity: string, ids: readonly string[]) => Write;
  readonly createOption: (
    actor: Actor,
    fieldId: string,
    input: { readonly id: string; readonly label: string },
  ) => Write<NotFound>;
  readonly updateOption: (
    actor: Actor,
    fieldId: string,
    optionId: string,
    input: { readonly label?: string | undefined; readonly archived?: boolean | undefined },
  ) => Write<NotFound>;
  readonly reorderOptions: (
    actor: Actor,
    fieldId: string,
    ids: readonly string[],
  ) => Write<NotFound>;
  readonly putValue: (actor: Actor, input: PutValueInput) => Write<NotFound>;
  /**
   * The live, agent-filled field a member asked to fill on every record ("Fill the rest"), and
   * how many records it would fill. A read: it writes nothing.
   */
  readonly fillTarget: (
    actor: Actor,
    fieldId: string,
    refill: boolean,
  ) => Effect.Effect<FillTarget, NoActiveWorkspace | Invalid | NotFound>;
  readonly agentList: (
    actor: Actor,
    entity: string,
    recordId?: string,
  ) => Effect.Effect<readonly AgentField[], NoActiveWorkspace | Invalid>;
  readonly agentSet: (actor: Actor, input: AgentSetInput) => Write<NotFound>;
}

export class Fields extends Context.Service<Fields, FieldsService>()("@comp/api/fields/Fields") {
  /** Needs a `FieldStore`. */
  static readonly layer = Layer.effect(
    Fields,
    Effect.gen(function* () {
      return Fields.of({
        ...(yield* makeDefinitionWrites),
        ...(yield* makeOptionWrites),
        ...(yield* makeValueWrites),
      });
    }),
  );
}
