import type { ScopeCoversService } from "@comp/core/compliance";
import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "./compliance/ComplianceKit.ts";
import {
  type ComplianceDeps,
  type ComplianceError,
  complianceWrite,
  notFound,
  txidOf,
} from "./compliance/context.ts";
import type { Actor } from "./record-writes.ts";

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

export function makeVendorDocuments(deps: ComplianceDeps): VendorDocumentsService {
  const write = complianceWrite(deps);

  return {
    update: (actor, id, input) =>
      write(actor, "update vendor document", async ({ tx, caller, event }) => {
        const document = await tx.orm.public.VendorDocument.where({
          workspaceId: caller.workspaceId,
          id,
        }).first();

        if (!document) throw notFound("document");

        const scope = input.scope_covers_service;

        if (scope === undefined || scope === document.scopeCoversService) return;

        await tx.orm.public.VendorDocument.where({ id }).update({ scopeCoversService: scope });

        // The vendor's signal reads its reports (9.3), so the vendor changed.
        await event({
          type: "vendor.updated",
          subjectId: document.vendorId,
          payload: { change: "details" },
        });
      }).pipe(Effect.map(txidOf)),
  };
}

export class VendorDocuments extends Context.Service<VendorDocuments, VendorDocumentsService>()(
  "@comp/api/services/VendorDocuments",
) {
  static readonly layer = Layer.effect(
    VendorDocuments,
    Effect.gen(function* () {
      return makeVendorDocuments(yield* ComplianceKit);
    }),
  ).pipe(Layer.provide(ComplianceKit.layer));
}
