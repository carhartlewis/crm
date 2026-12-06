import { Context, Effect, Layer } from "effect";
import { Images } from "../../platform/images.ts";
import { VendorLogoStore, type VendorLogoStoreService } from "./vendor-logos-store.ts";

/**
 * Vendor logos (ADR 0023): copied into our storage through `ImageCache.logo` (context.dev
 * when its key is set, else the favicon), never hotlinked, and written to `vendor.logo` so they
 * sync. A copy runs after the write that set or changed a domain commits, off the request path; a
 * vendor whose domain changed meanwhile keeps waiting for its own copy.
 */

export type { VendorLogoRow } from "./vendor-logos-store.ts";

export interface VendorLogoDeps {
  readonly store: VendorLogoStoreService;
  /** `ImageCache.logo`: the stored logo's URL, or null when none was found. */
  readonly logo: (website: string) => Effect.Effect<string | null, unknown>;
}

/** Gives a vendor with a domain and no logo its logo. Never fails: no logo shows initials. */
export const ensureVendorLogo = Effect.fnUntraced(function* (
  deps: VendorLogoDeps,
  workspaceId: string,
  vendorId: string,
) {
  const vendor = yield* deps.store
    .vendor(workspaceId, vendorId)
    .pipe(Effect.orElseSucceed(() => null));

  if (!vendor?.domain || vendor.logo) return;

  const url = yield* deps.logo(`https://${vendor.domain}`).pipe(Effect.orElseSucceed(() => null));

  if (!url) return;

  yield* Effect.ignore(deps.store.setLogo(workspaceId, vendorId, vendor.domain, url));
});

/**
 * Gives vendors that have a domain but no logo theirs, one at a time, when the API starts:
 * vendors made before logos were copied, such as the phase 2 connection migration's. Never fails.
 */
export const backfillVendorLogos = Effect.fnUntraced(function* (deps: VendorLogoDeps, limit = 500) {
  const rows = yield* deps.store.missing(limit).pipe(Effect.orElseSucceed(() => []));

  // One at a time, to go easy on the logo sources.
  for (const row of rows) yield* ensureVendorLogo(deps, row.workspaceId, row.id);
});

export interface VendorLogosService {
  readonly ensure: (workspaceId: string, vendorId: string) => Effect.Effect<void>;
  readonly backfill: (limit?: number) => Effect.Effect<void>;
}

export class VendorLogos extends Context.Service<VendorLogos, VendorLogosService>()(
  "@comp/api/vendors/VendorLogos",
) {
  /** Needs `VendorLogoStore` and `Images`. */
  static readonly layer = Layer.effect(
    VendorLogos,
    Effect.gen(function* () {
      const images = yield* Images;

      const deps: VendorLogoDeps = {
        store: yield* VendorLogoStore,
        logo: (website) => Effect.tryPromise(() => images.logo(website)),
      };

      const ensure = Effect.fn("VendorLogos.ensure")(function* (
        workspaceId: string,
        vendorId: string,
      ) {
        yield* ensureVendorLogo(deps, workspaceId, vendorId);
      });

      const backfill = Effect.fn("VendorLogos.backfill")(function* (limit?: number) {
        yield* backfillVendorLogos(deps, limit);
      });

      return VendorLogos.of({ ensure, backfill });
    }),
  );
}
