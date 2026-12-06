import type {
  VendorCriticality,
  VendorDocumentKind,
  VendorRequirementStatus,
  VendorStatus,
} from "@comp/core/compliance";
import { Context, Effect, Layer } from "effect";
import { type ComplianceError, txidOf } from "../compliance/context.ts";
import type { StoredFile } from "../compliance/files.ts";
import { dieOnStoreError } from "../../platform/failures.ts";
import type { Actor } from "../records/record-writes.ts";
import { VendorLogos } from "./vendor-logos.ts";
import { type LogoCopy, VendorsStore } from "./vendors-store.ts";

/**
 * Vendors (spec 4.7, 9.1.2, 9.3, 12). Any member adds and edits vendors and uploads their
 * reports; owners and admins archive. A vendor's `integration` comes from its domain when the
 * catalog or a custom connector has an entry for it, and the vendor connects through
 * `Connections`. An upload records `vendor_document.added`, and `vendor-reports` reads the report.
 */

export { integrationOfDomain, type ConnectorDomain, vendorDomain } from "./vendors-rules.ts";

export interface CreateVendorInput {
  readonly id: string;
  readonly name: string;
  readonly domain?: string | null | undefined;
  readonly criticality?: VendorCriticality | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly data_shared?: readonly string[] | undefined;
  readonly is_subprocessor?: boolean | undefined;
}

export interface UpdateVendorInput {
  readonly name?: string | undefined;
  readonly domain?: string | null | undefined;
  readonly criticality?: VendorCriticality | undefined;
  readonly status?: VendorStatus | undefined;
  readonly owner_user_id?: string | null | undefined;
  readonly data_shared?: readonly string[] | undefined;
  readonly is_subprocessor?: boolean | undefined;
  readonly inherent_score?: number | null | undefined;
  readonly residual_score?: number | null | undefined;
  readonly review_due_at?: string | null | undefined;
  readonly archived?: boolean | undefined;
}

/** A report a member uploads for a vendor. */
export interface VendorDocumentUpload {
  readonly id: string;
  readonly kind: VendorDocumentKind;
  readonly file: { readonly filename: string; readonly data: string };
}

type Written = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface VendorsService {
  readonly create: (actor: Actor, input: CreateVendorInput) => Written;
  readonly update: (actor: Actor, id: string, input: UpdateVendorInput) => Written;
  readonly uploadDocument: (actor: Actor, vendorId: string, input: VendorDocumentUpload) => Written;
  readonly documentFile: (actor: Actor, id: string) => Effect.Effect<StoredFile, ComplianceError>;
  readonly decideRequirement: (
    actor: Actor,
    id: string,
    status: VendorRequirementStatus,
  ) => Written;
}

export class Vendors extends Context.Service<Vendors, VendorsService>()(
  "@comp/api/vendors/Vendors",
) {
  /**
   * Needs `VendorsStore` and `VendorLogos`. Logo copies run in the layer's scope, after the write
   * commits; vendors with a domain and no logo yet (made before logos were copied) get theirs
   * once, when the layer starts.
   */
  static readonly layer = Layer.effect(
    Vendors,
    Effect.gen(function* () {
      const store = yield* VendorsStore;
      const logos = yield* VendorLogos;
      const scope = yield* Effect.scope;

      yield* Effect.forkScoped(logos.backfill());

      /** Copies the logo a committed write asked for, off the request path. */
      // The copy starts at once, so it has begun by the time the write answers.
      const copyLogo = (logo: LogoCopy | null) =>
        logo
          ? Effect.asVoid(
              Effect.forkIn(logos.ensure(logo.workspaceId, logo.vendorId), scope, {
                startImmediately: true,
              }),
            )
          : Effect.void;

      const create = Effect.fn("Vendors.create")(function* (
        actor: Actor,
        input: CreateVendorInput,
      ) {
        const written = yield* store.create(actor, input);

        yield* copyLogo(written.result);

        return txidOf(written);
      }, dieOnStoreError);

      const update = Effect.fn("Vendors.update")(function* (
        actor: Actor,
        id: string,
        input: UpdateVendorInput,
      ) {
        const written = yield* store.update(actor, id, input);

        yield* copyLogo(written.result);

        return txidOf(written);
      }, dieOnStoreError);

      const uploadDocument = Effect.fn("Vendors.uploadDocument")(function* (
        actor: Actor,
        vendorId: string,
        input: VendorDocumentUpload,
      ) {
        return txidOf(yield* store.uploadDocument(actor, vendorId, input));
      }, dieOnStoreError);

      const documentFile = Effect.fn("Vendors.documentFile")(function* (actor: Actor, id: string) {
        return yield* store.documentFile(actor, id);
      }, dieOnStoreError);

      const decideRequirement = Effect.fn("Vendors.decideRequirement")(function* (
        actor: Actor,
        id: string,
        status: VendorRequirementStatus,
      ) {
        return txidOf(yield* store.decideRequirement(actor, id, status));
      }, dieOnStoreError);

      return Vendors.of({ create, update, uploadDocument, documentFile, decideRequirement });
    }),
  );
}
