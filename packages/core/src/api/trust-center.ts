import { Schema } from "effect";
import { TrustCenterStatus, TrustClaimReason } from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ComplianceErrors, Time } from "./compliance-common.ts";
import { TxId } from "./record-endpoints.ts";
import { Authentication } from "./authentication.ts";

// ─── Trust center (phase 4, spec 9.7, 11) ────────────────────────────────────────────────────

/** A trust claim as the shape syncs it. */
export const TrustClaimInfo = Schema.Struct({
  id: Schema.String,
  workspace_id: Schema.String,
  framework_id: Schema.String,
  control_id: Schema.String,
  eligible: Schema.Boolean,
  reason: TrustClaimReason,
  updated_at: Schema.String,
});

export type TrustClaimInfo = typeof TrustClaimInfo.Type;

export const ListTrustClaims = Schema.Struct({
  framework_id: Schema.optional(Schema.String),
  eligible: Schema.optional(Schema.Literals(["true", "false"])),
});

/**
 * What a trust center shows: each active framework with its eligible controls, the subprocessors
 * (vendors with `is_subprocessor` that are not archived) and the published policies. Ids, names
 * and dates only; never a control's notes, a proof or a policy's text.
 */
export const TrustCenterContent = Schema.Struct({
  frameworks: Schema.Array(
    Schema.Struct({
      framework_id: Schema.String,
      key: Schema.String,
      name: Schema.String,
      controls: Schema.Array(
        Schema.Struct({ control_id: Schema.String, scf_id: Schema.String, name: Schema.String }),
      ),
    }),
  ),
  subprocessors: Schema.Array(
    Schema.Struct({
      vendor_id: Schema.String,
      name: Schema.String,
      domain: Schema.NullOr(Schema.String),
      logo: Schema.NullOr(Schema.String),
      data_shared: Schema.Array(Schema.String),
    }),
  ),
  policies: Schema.Array(
    Schema.Struct({ policy_id: Schema.String, name: Schema.String, published_at: Schema.String }),
  ),
});

export type TrustCenterContent = typeof TrustCenterContent.Type;

/**
 * The publish state. `never_published` has no other field set. `stale_at` is the first change to
 * the claims, subprocessors or policies since the last publish; `live` is what the site shows.
 */
export const TrustCenterState = Schema.Struct({
  status: Schema.Union([TrustCenterStatus, Schema.Literal("never_published")]),
  revision: Schema.Number,
  published_at: Time,
  published_by_id: Schema.NullOr(Schema.String),
  withdrawn_at: Time,
  stale_at: Time,
  live: Schema.NullOr(TrustCenterContent),
});

export type TrustCenterState = typeof TrustCenterState.Type;

export const TrustCenterPublished = Schema.Struct({ revision: Schema.Number, txid: Schema.Number });

/**
 * The trust center (spec 9.7). Any member reads the publish state, the claims and the content
 * that publishing now would show (`GET /api/trust-center/content`, built from current rows).
 * Owners and admins publish and withdraw. The public site is its own spec.
 */
export class TrustCenterApi extends HttpApiGroup.make("trustCenter")
  .add(
    HttpApiEndpoint.get("state", "/", {
      success: TrustCenterState,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("claims", "/claims", {
      query: ListTrustClaims,
      success: Schema.Array(TrustClaimInfo),
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("content", "/content", {
      success: TrustCenterContent,
      error: ComplianceErrors,
    }),
    /** Copies the current content into the live site, and clears `stale_at`. */
    HttpApiEndpoint.post("publish", "/publish", {
      success: TrustCenterPublished,
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.post("withdraw", "/withdraw", {
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/trust-center") {}
