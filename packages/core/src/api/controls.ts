import { Schema } from "effect";
import { ControlStatus } from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Patchable, TxId } from "./record-endpoints.ts";
import { ComplianceErrors } from "./compliance-common.ts";
import { Authentication } from "./authentication.ts";

/** The text a control row leaves out of its shape, with the catalog's assessment objectives. */
export const ControlDetail = Schema.Struct({
  id: Schema.String,
  scf_id: Schema.String,
  description: Schema.String,
  question: Schema.NullOr(Schema.String),
  objectives: Schema.Array(Schema.Struct({ id: Schema.String, text: Schema.String })),
});

/** A member's changes to a control. The hub owns every other column. */
export const UpdateControl = Schema.Struct({
  status: Schema.optional(ControlStatus),
  /** Required with `not_applicable`. */
  not_applicable_reason: Patchable,
  owner_user_id: Patchable,
  notes: Patchable,
});

/** The text a requirement row leaves out of its shape. */
export const RequirementDetail = Schema.Struct({
  id: Schema.String,
  code: Schema.String,
  name: Schema.NullOr(Schema.String),
  text: Schema.NullOr(Schema.String),
});

/** Controls and requirements. Any member changes a control's status, owner and notes. */
export class ControlsApi extends HttpApiGroup.make("controls")
  .add(
    HttpApiEndpoint.get("getControl", "/controls/:id", {
      params: { id: Schema.String },
      success: ControlDetail,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("updateControl", "/controls/:id", {
      params: { id: Schema.String },
      payload: UpdateControl,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("getRequirement", "/requirements/:id", {
      params: { id: Schema.String },
      success: RequirementDetail,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}
