import { Schema } from "effect";
import { LinkSourceKind } from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { TxId } from "./record-endpoints.ts";
import { ComplianceErrors } from "./compliance-common.ts";
import { Authentication } from "./authentication.ts";

/** One link a member keeps on a source: the SCF control and the evidence item a fix proves. */
export const ControlLinkInput = Schema.Struct({
  scf_control_id: Schema.String,
  evidence_code: Schema.optional(Schema.NullOr(Schema.String)),
});

/**
 * A member's edit of a source's control links. `links` replaces the source's active links: a
 * control left out is removed (`removed_at`, so Jev never adds it again), a new one is added as a
 * member link, and a member link wins over Jev's.
 */
export const UpdateControlLinks = Schema.Struct({
  source_kind: LinkSourceKind,
  source_id: Schema.String,
  links: Schema.Array(ControlLinkInput).check(Schema.isMaxLength(20)),
});

/** Any member edits a source's control links (`Controls.updateLinks`, spec 9.1.6). */
export class ControlLinksApi extends HttpApiGroup.make("controlLinks")
  .add(
    HttpApiEndpoint.patch("update", "/control-links", {
      payload: UpdateControlLinks,
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}
