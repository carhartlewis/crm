import { Schema } from "effect";
import { ScopeCoversService } from "../compliance/index.ts";
import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { TxId } from "./record-endpoints.ts";
import { ComplianceErrors } from "./compliance-common.ts";
import { Authentication } from "./authentication.ts";

/** What a member sets on a vendor report. A value a member typed stays over the report read's. */
export const UpdateVendorDocument = Schema.Struct({
  scope_covers_service: Schema.optional(ScopeCoversService),
});

/**
 * Vendor reports (spec 9.3). Upload (`POST /api/vendors/:id/documents`) and requirement decisions
 * (`PATCH /api/vendor-requirements/:id`) are in `VendorsApi`.
 */
export class VendorDocumentsApi extends HttpApiGroup.make("vendorDocuments")
  .add(
    HttpApiEndpoint.patch("update", "/vendor-documents/:id", {
      params: { id: Schema.String },
      payload: UpdateVendorDocument,
      success: TxId,
      error: ComplianceErrors,
    }),
  )
  .middleware(Authentication) {}
