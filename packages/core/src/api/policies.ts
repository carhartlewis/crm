import { Schema } from "effect";
import {
  PolicyFact,
  PolicyFacts,
  PolicyVersionSource,
  ReviewFrequency,
} from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { Patchable, Text, TxId } from "./record-endpoints.ts";
import { ComplianceErrors, Time } from "./compliance-common.ts";
import { Authentication } from "./authentication.ts";

/** A control a policy proves, and the evidence item it proves there. */
export const PolicyControlLink = Schema.Struct({
  control_id: Schema.String,
  evidence_code: Schema.optional(Text),
});

export const CreatePolicy = Schema.Struct({
  /** `createId("pol")`. */
  id: Schema.String,
  name: Schema.String,
  description: Schema.optional(Text),
  owner_user_id: Schema.optional(Text),
  approver_user_id: Schema.optional(Text),
  review_frequency: Schema.optional(ReviewFrequency),
});

export const UpdatePolicy = Schema.Struct({
  classification: Schema.optional(
    Schema.Literals(["public", "internal", "confidential", "restricted"]),
  ),
  audience: Schema.optional(
    Schema.Literals(["everyone", "employees", "employees_and_contractors"]),
  ),
  name: Schema.optional(Schema.String),
  description: Patchable,
  owner_user_id: Patchable,
  approver_user_id: Patchable,
  review_frequency: Schema.optional(ReviewFrequency),
  next_review_at: Schema.optional(Time),
  /** Every control the policy proves; this list replaces the old one. */
  controls: Schema.optional(Schema.Array(PolicyControlLink)),
  /** Owners and admins: true archives the policy. */
  archived: Schema.optional(Schema.Boolean),
});

export const DraftPolicyVersion = Schema.Struct({
  /** `createId("plv")`. */
  id: Schema.String,
  /** Markdown. */
  body: Schema.String.check(Schema.isMaxLength(1_000_000)),
  /**
   * The tool facts the draft's text uses (spec 9.4); publishing copies them to `policy.facts`.
   * Left out, the draft keeps the policy's current facts.
   */
  facts: Schema.optional(PolicyFacts),
  /**
   * A drift draft (`source = drift`): the fact it brings back in line with the tools in use. The
   * `policy-draft` session sends it through `comp__draft_policy_version`.
   */
  drift_fact: Schema.optional(PolicyFact),
});

/** A version with the body its shape leaves out. */
export const PolicyVersionDetail = Schema.Struct({
  id: Schema.String,
  policy_id: Schema.String,
  revision: Schema.Number,
  status: Schema.String,
  source: PolicyVersionSource,
  drift_fact: Schema.NullOr(PolicyFact),
  facts: PolicyFacts,
  body: Schema.String,
});

/** Publishing or declining one draft version. */
export const DecideVersion = Schema.Struct({
  version_id: Schema.String,
  /** Why a draft was declined. */
  reason: Schema.optional(Text),
});

export class PoliciesApi extends HttpApiGroup.make("policies")
  .add(
    HttpApiEndpoint.post("create", "/", {
      payload: CreatePolicy,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.patch("update", "/:id", {
      params: { id: Schema.String },
      payload: UpdatePolicy,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("workingCopy", "/:id/working-copy/:base", {
      params: { id: Schema.String, base: Schema.String },
      success: Schema.Struct({ body: Schema.NullOr(Schema.String), revision: Schema.Int }),
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.put("saveWorkingCopy", "/:id/working-copy/:base", {
      params: { id: Schema.String, base: Schema.String },
      payload: Schema.Struct({
        body: Schema.String.check(Schema.isMaxLength(1_000_000)),
        revision: Schema.Int,
      }),
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("draftVersion", "/:id/versions", {
      params: { id: Schema.String },
      payload: DraftPolicyVersion,
      success: TxId,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("getVersion", "/:id/versions/:versionId", {
      params: { id: Schema.String, versionId: Schema.String },
      success: PolicyVersionDetail,
      error: ComplianceErrors,
    }),
    /** Its approver, owners and admins. */
    HttpApiEndpoint.post("publish", "/:id/publish", {
      params: { id: Schema.String },
      payload: DecideVersion,
      success: TxId,
      error: ComplianceErrors,
    }),
    /**
     * Its approver, owners and admins. Takes the published version back: nobody is asked to sign
     * it, and publishing that version again keeps its signatures.
     */
    HttpApiEndpoint.post("unpublish", "/:id/unpublish", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }),
    /**
     * Its approver, owners and admins. Declining a drift draft emits `policy.declined`, which
     * closes the drift task.
     */
    HttpApiEndpoint.post("decline", "/:id/decline", {
      params: { id: Schema.String },
      payload: DecideVersion,
      success: TxId,
      error: ComplianceErrors,
    }),
    /** The caller acknowledges the published version, as a check on their person. */
    HttpApiEndpoint.post("acknowledge", "/:id/acknowledge", {
      params: { id: Schema.String },
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/policies") {}
