import { Schema } from "effect";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Patchable, Text, TxId } from "./record-endpoints.ts";
import { AgentUnavailable, Invalid, NoActiveWorkspace, NotFound } from "./errors.ts";
import { Authentication } from "./authentication.ts";

/** A new custom field (`@comp/core/fields`); its key is made from the label. */
export const CreateField = Schema.Struct({
  /** `createId("fdf")`. */
  id: Schema.String,
  /** `company`, `contact` or `deal`. */
  entity: Schema.String,
  label: Schema.String,
  /** One of `FIELD_TYPES`; fixed once created. */
  type: Schema.String,
  agent_filled: Schema.optional(Schema.Boolean),
  agent_brief: Schema.optional(Text),
  required: Schema.optional(Schema.Boolean),
  show_on_sheet: Schema.optional(Schema.Boolean),
  show_on_table: Schema.optional(Schema.Boolean),
  show_on_filter: Schema.optional(Schema.Boolean),
  /** Select fields: the options in order, each with a `createId("fop")` id. */
  options: Schema.optional(
    Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  ),
});

export const UpdateField = Schema.Struct({
  label: Schema.optional(Schema.String),
  agent_filled: Schema.optional(Schema.Boolean),
  agent_brief: Patchable,
  required: Schema.optional(Schema.Boolean),
  show_on_sheet: Schema.optional(Schema.Boolean),
  show_on_table: Schema.optional(Schema.Boolean),
  show_on_filter: Schema.optional(Schema.Boolean),
  /** True archives the field (hidden everywhere, values kept), false restores it. */
  archived: Schema.optional(Schema.Boolean),
});

/** A field's value on one record. `null` clears it. Select values are option ids. */
export const PutFieldValue = Schema.Struct({
  /** `createId("fvl")` for a value the record doesn't have yet; ignored when it has one. */
  id: Schema.optional(Schema.String),
  field_id: Schema.String,
  record_id: Schema.String,
  value: Schema.NullOr(Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
});

const FieldErrors = [NotFound, NoActiveWorkspace, Invalid];

/**
 * "Fill the rest" would touch more records than the `fill-field` workflow allows (its `fill`
 * step's `maxItems`). An owner or admin can raise the limit in the workflow.
 */
export class FillTooLarge extends Schema.TaggedError<FillTooLarge>()(
  "FillTooLarge",
  { message: Schema.String, count: Schema.Number, max: Schema.Number },
  { httpApiStatus: 400 },
) {}

/** How many records "Fill the rest" would fill, before it starts (spec 9.1). */
export const FillEstimate = Schema.Struct({
  /** Records of the field's entity that have no value (with `refill`, or an agent's value). */
  count: Schema.Number,
  /** The most the `fill-field` workflow fills in one run. */
  max: Schema.Number,
  entity: Schema.String,
  label: Schema.String,
});

/** A press of "Fill the rest": `pressId` is made per press, so a double press starts one run. */
export const StartFill = Schema.Struct({
  pressId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  /** Replace values an agent set earlier (the brief changed). Never a member's values. */
  refill: Schema.optional(Schema.Boolean),
});

/** The run that fills the field; `existing` when one was already going for it. */
export const StartedRun = Schema.Struct({ runId: Schema.String, existing: Schema.Boolean });

/** Custom fields of companies, contacts and deals; reads sync through the `FIELD_*` shapes. */
export class FieldsApi extends HttpApiGroup.make("fields")
  .add(
    HttpApiEndpoint.post("create", "/", {
      payload: CreateField,
      success: TxId,
      error: FieldErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: UpdateField,
      success: TxId,
      error: FieldErrors,
    }),
    /** Sets the order of an entity's fields: `ids` first to last. */
    HttpApiEndpoint.put("reorder", "/order", {
      payload: Schema.Struct({ entity: Schema.String, ids: Schema.Array(Schema.String) }),
      success: TxId,
      error: FieldErrors,
    }),
    HttpApiEndpoint.post("createOption", "/:id/options", {
      params: { id: Schema.String },
      payload: Schema.Struct({ id: Schema.String, label: Schema.String }),
      success: TxId,
      error: FieldErrors,
    }),
    HttpApiEndpoint.patch("updateOption", "/:id/options/:optionId", {
      params: { id: Schema.String, optionId: Schema.String },
      payload: Schema.Struct({
        label: Schema.optional(Schema.String),
        /** True hides the option from pickers; values that use it keep it. */
        archived: Schema.optional(Schema.Boolean),
      }),
      success: TxId,
      error: FieldErrors,
    }),
    HttpApiEndpoint.put("reorderOptions", "/:id/options/order", {
      params: { id: Schema.String },
      payload: Schema.Struct({ ids: Schema.Array(Schema.String) }),
      success: TxId,
      error: FieldErrors,
    }),
    HttpApiEndpoint.put("putValue", "/values", {
      payload: PutFieldValue,
      success: TxId,
      error: FieldErrors,
    }),
    /** "Fill the rest", step 1: how many records it would fill (`?refill=1` for "Fill again"). */
    HttpApiEndpoint.get("fillEstimate", "/:id/fill/estimate", {
      params: { id: Schema.String },
      query: { refill: Schema.optional(Schema.String) },
      success: FillEstimate,
      error: FieldErrors,
    }),
    /**
     * "Fill the rest": a manual run of the workspace's `fill-field` system workflow (spec 9.1).
     * One live run per field: a second press answers the run that is already going.
     */
    HttpApiEndpoint.post("fill", "/:id/fill", {
      params: { id: Schema.String },
      payload: StartFill,
      success: StartedRun,
      error: [...FieldErrors, FillTooLarge, AgentUnavailable],
    }),
  )
  .middleware(Authentication)
  .prefix("/fields") {}
