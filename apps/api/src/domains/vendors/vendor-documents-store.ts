import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { WriteCall } from "../compliance/context.ts";
import type { Actor } from "../records/record-writes.ts";
import type { UpdateVendorDocumentInput } from "./vendor-documents.ts";
import { pgVendorDocumentsStore } from "./vendor-documents-store-pg.ts";

/** The port for vendor reports: each call writes in one compliance transaction. */
export interface VendorDocumentsStoreService {
  readonly update: (actor: Actor, id: string, input: UpdateVendorDocumentInput) => WriteCall<void>;
}

export class VendorDocumentsStore extends Context.Service<
  VendorDocumentsStore,
  VendorDocumentsStoreService
>()("@comp/api/vendors/VendorDocumentsStore") {
  /** The Postgres adapter; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    VendorDocumentsStore,
    Effect.gen(function* () {
      return pgVendorDocumentsStore(yield* ComplianceKit);
    }),
  );
}
