import type { VendorRequirementStatus } from "@comp/core/compliance";
import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "../compliance/compliance-kit.ts";
import type { StoreCall, WriteCall } from "../compliance/context.ts";
import type { StoredFile } from "../compliance/files.ts";
import type { Actor } from "../records/record-writes.ts";
import type { CreateVendorInput, UpdateVendorInput, VendorDocumentUpload } from "./vendors.ts";
import { pgVendorsStore } from "./vendors-store-pg.ts";

/** A vendor whose logo the write asks to copy, once it commits. */
export interface LogoCopy {
  readonly workspaceId: string;
  readonly vendorId: string;
}

/** The port for vendors, their reports and customer requirements: one transaction per call. */
export interface VendorsStoreService {
  /** Adds a vendor; the logo to copy when it has a domain. */
  readonly create: (actor: Actor, input: CreateVendorInput) => WriteCall<LogoCopy | null>;
  /** Edits a vendor; the logo to copy when its domain changed. */
  readonly update: (
    actor: Actor,
    id: string,
    input: UpdateVendorInput,
  ) => WriteCall<LogoCopy | null>;
  readonly uploadDocument: (
    actor: Actor,
    vendorId: string,
    input: VendorDocumentUpload,
  ) => WriteCall<void>;
  readonly documentFile: (actor: Actor, id: string) => StoreCall<StoredFile>;
  readonly decideRequirement: (
    actor: Actor,
    id: string,
    status: VendorRequirementStatus,
  ) => WriteCall<void>;
}

export class VendorsStore extends Context.Service<VendorsStore, VendorsStoreService>()(
  "@comp/api/vendors/VendorsStore",
) {
  /** The Postgres adapter; needs `ComplianceKit`. */
  static readonly layer = Layer.effect(
    VendorsStore,
    Effect.gen(function* () {
      return pgVendorsStore(yield* ComplianceKit);
    }),
  );
}
