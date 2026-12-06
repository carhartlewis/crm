import { Schema } from "effect";
import {
  FindingResolvedBy,
  FindingStatus,
  LinkedBy,
  ScoreLevel,
  Severity,
} from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ComplianceErrors, Time } from "./compliance-common.ts";
import { Text, TxId } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

/** A high or critical finding sent to `wont_fix` without a risk acceptance. */
export class AcceptanceRequired extends Schema.TaggedError<AcceptanceRequired>()(
  "AcceptanceRequired",
  { message: Schema.String },
  { httpApiStatus: 422 },
) {}

/** A vendor finding as the shape syncs it (without `details`). */
export const VendorFindingInfo = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  vendor_id: Schema.String,
  connection_id: Schema.NullOr(Schema.String),
  fingerprint: Schema.String,
  provider: Schema.String,
  account_key: Schema.String,
  region: Schema.String,
  check_id: Schema.String,
  check_title: Schema.String,
  service: Schema.NullOr(Schema.String),
  resource_id: Schema.String,
  resource_kind: Schema.NullOr(Schema.String),
  severity: Severity,
  status: FindingStatus,
  resolved_by: Schema.NullOr(FindingResolvedBy),
  suppressed: Schema.Boolean,
  suppression_reason: Schema.NullOr(Schema.String),
  verified_absent: Schema.Boolean,
  verified_at: Time,
  verified_scan_id: Schema.NullOr(Schema.String),
  fix_applied_at: Time,
  first_found_at: Schema.String,
  last_seen_at: Schema.String,
  last_scan_id: Schema.NullOr(Schema.String),
  risk_id: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  updated_at: Schema.String,
});

export type VendorFindingInfo = typeof VendorFindingInfo.Type;

/** A control link of a source, from `source_control_link`. */
export const ControlLinkInfo = Schema.Struct({
  scf_control_id: Schema.String,
  linked_by: LinkedBy,
  confidence: Schema.NullOr(Schema.Number),
  evidence_code: Schema.NullOr(Schema.String),
  removed_at: Time,
});

/** A finding with what its row leaves out of the shape: the Prowler result and its links. */
export const VendorFindingDetail = Schema.Struct({
  ...VendorFindingInfo.fields,
  details: Schema.NullOr(Schema.Unknown),
  links: Schema.Array(ControlLinkInfo),
});

export const ListVendorFindings = Schema.Struct({
  vendor_id: Schema.optional(Schema.String),
  severity: Schema.optional(Severity),
  status: Schema.optional(FindingStatus),
  /** An SCF control id, such as `IAC-02`: findings linked to it. */
  control: Schema.optional(Schema.String),
});

/** Owners and admins: the acceptance that `wont_fix` on a high or critical finding needs. */
export const FindingAcceptance = Schema.Struct({
  /** `createId("rac")`. */
  id: Schema.String,
  note: Schema.optional(Text),
  residual_likelihood: ScoreLevel,
  residual_impact: ScoreLevel,
  /** Required, and at most 365 days from now. */
  expires_at: Schema.String,
});

export const SetFindingStatus = Schema.Struct({
  status: FindingStatus,
  /** Required with `wont_fix` on a high or critical finding (`AcceptanceRequired`). */
  acceptance: Schema.optional(FindingAcceptance),
});

/** Findings of vendor scans (spec 9.1.6). */
export class VendorFindingsApi extends HttpApiGroup.make("vendorFindings")
  .add(
    HttpApiEndpoint.get("list", "/vendor-findings", {
      query: ListVendorFindings,
      success: Schema.Array(VendorFindingInfo),
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("get", "/vendor-findings/:id", {
      params: { id: Schema.String },
      success: VendorFindingDetail,
      error: ComplianceErrors,
    }),
    /**
     * Any member sets a status; `wont_fix` on a high or critical finding needs `acceptance`,
     * which only owners and admins may send.
     */
    HttpApiEndpoint.patch("setStatus", "/vendor-findings/:id", {
      params: { id: Schema.String },
      payload: SetFindingStatus,
      success: TxId,
      error: [...ComplianceErrors, AcceptanceRequired],
    }),
  )
  .middleware(Authentication) {}
