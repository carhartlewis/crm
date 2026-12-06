import { Schema } from "effect";
import {
  VendorCriticality,
  VendorDocumentKind,
  VendorRequirementStatus,
  VendorStatus,
} from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Patchable, Text, TxId } from "./record-endpoints.ts";
import { ComplianceErrors, ComplianceFile, FileBody, Time } from "./compliance-common.ts";
import { Authentication } from "./authentication.ts";

/** A vendor risk score: likelihood times impact, 1 to 25. */
const VendorScore = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 25 }));

export const CreateVendor = Schema.Struct({
  /** `createId("vnd")`. */
  id: Schema.String,
  name: Schema.String,
  domain: Schema.optional(Text),
  criticality: Schema.optional(VendorCriticality),
  owner_user_id: Schema.optional(Text),
  data_shared: Schema.optional(Schema.Array(Schema.String)),
  is_subprocessor: Schema.optional(Schema.Boolean),
});

export const UpdateVendor = Schema.Struct({
  name: Schema.optional(Schema.String),
  domain: Patchable,
  criticality: Schema.optional(VendorCriticality),
  /** `archived` through `archived` below. */
  status: Schema.optional(VendorStatus),
  owner_user_id: Patchable,
  data_shared: Schema.optional(Schema.Array(Schema.String)),
  is_subprocessor: Schema.optional(Schema.Boolean),
  inherent_score: Schema.optional(Schema.NullOr(VendorScore)),
  residual_score: Schema.optional(Schema.NullOr(VendorScore)),
  review_due_at: Schema.optional(Time),
  /** Owners and admins: true archives the vendor. */
  archived: Schema.optional(Schema.Boolean),
});

export const UploadVendorDocument = Schema.Struct({
  /** `createId("vdc")`. */
  id: Schema.String,
  kind: VendorDocumentKind,
  file: ComplianceFile,
});

export class VendorsApi extends HttpApiGroup.make("vendors")
  .add(
    HttpApiEndpoint.post("create", "/vendors", {
      payload: CreateVendor,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("update", "/vendors/:id", {
      params: { id: Schema.String },
      payload: UpdateVendor,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("uploadDocument", "/vendors/:id/documents", {
      params: { id: Schema.String },
      payload: UploadVendorDocument,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("documentFile", "/vendor-documents/:id/file", {
      params: { id: Schema.String },
      success: FileBody,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("decideRequirement", "/vendor-requirements/:id", {
      params: { id: Schema.String },
      payload: Schema.Struct({ status: VendorRequirementStatus }),
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}
