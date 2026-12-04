import type { Db } from "@comp/core/db";

/**
 * Vendor logos (ADR 0023): copied into our storage through `ImageCache.logo` (context.dev when its
 * key is set, else the favicon), never hotlinked, and written to `vendor.logo` so they sync. A
 * copy runs after the write that gave a vendor a domain commits, off the request path, and writes
 * only while the vendor still has that domain, so a vendor never shows another domain's logo.
 */

export interface VendorLogoRow {
  readonly workspaceId: string;
  readonly id: string;
  readonly domain: string | null;
  readonly logo: string | null;
}

export interface VendorLogoStore {
  readonly vendor: (workspaceId: string, vendorId: string) => Promise<VendorLogoRow | null>;
  /** Writes the logo if the vendor's domain is still `domain`. */
  readonly setLogo: (
    workspaceId: string,
    vendorId: string,
    domain: string,
    logo: string,
  ) => Promise<void>;
  /** Vendors that are not archived and have a domain but no logo, newest first. */
  readonly missing: (limit: number) => Promise<readonly VendorLogoRow[]>;
}

export interface VendorLogoDeps {
  readonly store: VendorLogoStore;
  /** `ImageCache.logo`: the stored logo's URL, or null when none was found. */
  readonly logo: (website: string) => Promise<string | null>;
}

/** Gives a vendor that has a domain and no logo its logo. Never throws: no logo shows initials. */
export async function ensureVendorLogo(
  deps: VendorLogoDeps,
  workspaceId: string,
  vendorId: string,
): Promise<void> {
  const vendor = await deps.store.vendor(workspaceId, vendorId).catch(() => null);

  if (!vendor?.domain || vendor.logo) return;

  const url = await deps.logo(`https://${vendor.domain}`).catch(() => null);

  if (!url) return;

  await deps.store.setLogo(workspaceId, vendorId, vendor.domain, url).catch(() => undefined);
}

/**
 * Gives vendors that have a domain but no logo theirs, one at a time, once when the API starts:
 * vendors made before logos were copied. Never throws.
 */
export async function backfillVendorLogos(deps: VendorLogoDeps, limit = 500): Promise<void> {
  for (const row of await deps.store.missing(limit).catch(() => [])) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time, to go easy on the logo sources.
    await ensureVendorLogo(deps, row.workspaceId, row.id);
  }
}

export function pgVendorLogoStore(db: Db): VendorLogoStore {
  return {
    vendor: async (workspaceId, id) => {
      const row = await db.orm.public.Vendor.where({ workspaceId, id }).first();

      return row ? { workspaceId, id, domain: row.domain, logo: row.logo } : null;
    },
    setLogo: async (workspaceId, id, domain, logo) => {
      await db.orm.public.Vendor.where({ workspaceId, id, domain }).update({
        logo,
        updatedAt: new Date(),
      });
    },
    missing: (limit) =>
      db.transaction(async (tx) => {
        const rows = await tx.query(
          tx.raw.sql`SELECT id, workspace_id, domain FROM vendor
            WHERE domain IS NOT NULL AND logo IS NULL AND status <> 'archived'
            ORDER BY created_at DESC LIMIT ${limit}`
            .returnsRow({ id: "pg/text@1", workspace_id: "pg/text@1", domain: "pg/text@1" })
            .build(),
        );

        return [...rows].map((row) => ({
          workspaceId: row.workspace_id,
          id: row.id,
          domain: row.domain,
          logo: null,
        }));
      }),
  };
}
