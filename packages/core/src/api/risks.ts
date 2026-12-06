import { Schema } from "effect";
import { RiskStatus, RiskTreatment, ScoreLevel } from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Patchable, Text, TxId } from "./record-endpoints.ts";
import { ComplianceErrors, Time } from "./compliance-common.ts";
import { Authentication } from "./authentication.ts";

const RiskScores = {
  inherent_likelihood: Schema.optional(Schema.NullOr(ScoreLevel)),
  inherent_impact: Schema.optional(Schema.NullOr(ScoreLevel)),
  residual_likelihood: Schema.optional(Schema.NullOr(ScoreLevel)),
  residual_impact: Schema.optional(Schema.NullOr(ScoreLevel)),
};

export const CreateRisk = Schema.Struct({
  /** `createId("rsk")`. */
  id: Schema.String,
  title: Schema.String,
  description: Schema.optional(Text),
  category: Schema.optional(Text),
  /** An SCF risk, such as `R-AC-4`. */
  scf_risk_id: Schema.optional(Text),
  owner_user_id: Schema.optional(Text),
  treatment: Schema.optional(RiskTreatment),
  treatment_note: Schema.optional(Text),
  review_due_at: Schema.optional(Time),
  /** The controls it threatens, as member links. */
  control_ids: Schema.optional(Schema.Array(Schema.String)),
  ...RiskScores,
});

export const UpdateRisk = Schema.Struct({
  title: Schema.optional(Schema.String),
  description: Patchable,
  category: Patchable,
  scf_risk_id: Patchable,
  owner_user_id: Patchable,
  treatment: Schema.optional(RiskTreatment),
  treatment_note: Patchable,
  status: Schema.optional(RiskStatus),
  review_due_at: Schema.optional(Time),
  /** Every member link; this list replaces the old member links. Hub links stay. */
  control_ids: Schema.optional(Schema.Array(Schema.String)),
  /** Owners and admins: true archives the risk. */
  archived: Schema.optional(Schema.Boolean),
  ...RiskScores,
});

export const AcceptRisk = Schema.Struct({
  /** `createId("rac")`. */
  id: Schema.String,
  note: Schema.optional(Text),
  residual_likelihood: ScoreLevel,
  residual_impact: ScoreLevel,
  /** Required, and at most 365 days from now. */
  expires_at: Schema.String,
});

/** Risks and risk acceptances. Owners and admins accept and revoke. */
export class RisksApi extends HttpApiGroup.make("risks")
  .add(
    HttpApiEndpoint.post("create", "/risks", {
      payload: CreateRisk,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("update", "/risks/:id", {
      params: { id: Schema.String },
      payload: UpdateRisk,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("accept", "/risks/:id/acceptances", {
      params: { id: Schema.String },
      payload: AcceptRisk,
      success: TxId,
      error: ComplianceErrors,
    }),
    /** Takes effect at once: `risk_acceptance.expired` follows the revoke. */
    HttpApiEndpoint.post("revokeAcceptance", "/risk-acceptances/:id/revoke", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}
