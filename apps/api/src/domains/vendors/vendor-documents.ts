import type { ScopeCoversService } from "@comp/core/compliance";
import { Context, Effect, Layer } from "effect";
import { type ComplianceError, txidOf } from "../compliance/context.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import type { Actor } from "../records/record-writes.ts";
import { VendorDocumentsStore } from "./vendor-documents-store.ts";

/**
 * Vendor reports (spec 9.3) besides upload and requirement decisions, which are in `Vendors`: a
 * member sets whether an ISO certificate's scope covers the vendor's service (a value the report
 * read then keeps). The report part of the vendor's review task is in `vendor-report-tasks.ts`;
 * the clock makes `vendor_document.expiring` and `.expired` from `valid_until` (`hub/clock.ts`).
 */

export interface UpdateVendorDocumentInput {
  readonly scope_covers_service?: ScopeCoversService | undefined;
}

export interface VendorDocumentsService {
  readonly update: (
    actor: Actor,
    id: string,
    input: UpdateVendorDocumentInput,
  ) => Effect.Effect<{ readonly txid: number }, ComplianceError>;
}

export class VendorDocuments extends Context.Service<VendorDocuments, VendorDocumentsService>()(
  "@comp/api/vendors/VendorDocuments",
) {
  /** Needs `VendorDocumentsStore`. */
  static readonly layer = Layer.effect(
    VendorDocuments,
    Effect.gen(function* () {
      const store = yield* VendorDocumentsStore;

      const update = Effect.fn("VendorDocuments.update")(function* (
        actor: Actor,
        id: string,
        input: UpdateVendorDocumentInput,
      ) {
        return txidOf(yield* store.update(actor, id, input));
      }, dieOnStoreError);

      return VendorDocuments.of({ update });
    }),
  );
}
