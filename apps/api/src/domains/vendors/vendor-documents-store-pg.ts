import { notFound } from "../compliance/context.ts";
import { type ComplianceDeps, complianceWrite } from "../compliance/context-pg.ts";
import type { VendorDocumentsStoreService } from "./vendor-documents-store.ts";

/** The Postgres adapter of `VendorDocumentsStore`. */
export function pgVendorDocumentsStore(deps: ComplianceDeps): VendorDocumentsStoreService {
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
      }),
  };
}
