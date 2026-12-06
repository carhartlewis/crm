import { Schema } from "effect";
import { PolicyFact } from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ComplianceErrors } from "./compliance-common.ts";
import { Authentication } from "./authentication.ts";

// ─── Policy templates (spec 9.4) ─────────────────────────────────────────────────────────────

/** A template of `@comp/compliance/policy-templates`, for the web picker. */
export const PolicyTemplateInfo = Schema.Struct({
  /** Kebab case, such as `access-control`. */
  key: Schema.String,
  name: Schema.String,
  description: Schema.String,
  /** The SCF evidence request list items a policy made from it proves, such as `E-GOV-01.16`. */
  evidence: Schema.Array(Schema.String),
  /** The tool facts the body names, in catalog order. */
  facts: Schema.Array(PolicyFact),
});

export type PolicyTemplateInfo = typeof PolicyTemplateInfo.Type;

/** A template with its Markdown: `{{company}}` and `{{<fact>}}` placeholders. */
export const PolicyTemplateDetail = Schema.Struct({
  ...PolicyTemplateInfo.fields,
  body: Schema.String,
});

export type PolicyTemplateDetail = typeof PolicyTemplateDetail.Type;

/** The policy template set. Any member reads it. */
export class PolicyTemplatesApi extends HttpApiGroup.make("policyTemplates")
  .add(
    HttpApiEndpoint.get("list", "/", {
      success: Schema.Array(PolicyTemplateInfo),
      error: ComplianceErrors,
    }),
    HttpApiEndpoint.get("get", "/:key", {
      params: { key: Schema.String },
      success: PolicyTemplateDetail,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication)
  .prefix("/policy-templates") {}
