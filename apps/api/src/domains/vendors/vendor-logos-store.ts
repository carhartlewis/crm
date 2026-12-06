/**
 * The port for vendor logos (ADR 0023): the vendor rows a logo copy reads and writes.
 * `vendor-logos-store-pg.ts` is the Postgres adapter.
 */
import { Context, Effect, Layer } from "effect";
import { Database } from "../../platform/database.ts";
import type { StoreError } from "../../platform/failures.ts";
import { pgVendorLogoStore } from "./vendor-logos-store-pg.ts";

export interface VendorLogoRow {
  readonly workspaceId: string;
  readonly id: string;
  readonly domain: string | null;
  readonly logo: string | null;
}

export interface VendorLogoStoreService {
  readonly vendor: (
    workspaceId: string,
    vendorId: string,
  ) => Effect.Effect<VendorLogoRow | null, StoreError>;
  /** Writes the logo if the vendor's domain is still `domain`. */
  readonly setLogo: (
    workspaceId: string,
    vendorId: string,
    domain: string,
    logo: string,
  ) => Effect.Effect<void, StoreError>;
  /** Vendors with a domain and no logo, newest first. */
  readonly missing: (limit: number) => Effect.Effect<readonly VendorLogoRow[], StoreError>;
}

export class VendorLogoStore extends Context.Service<VendorLogoStore, VendorLogoStoreService>()(
  "@comp/api/vendors/VendorLogoStore",
) {
  static readonly layer = Layer.effect(
    VendorLogoStore,
    Effect.gen(function* () {
      return pgVendorLogoStore(yield* Database);
    }),
  );
}
