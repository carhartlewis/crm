import type { Db } from "@comp/core/db";

/**
 * Vendor logos (ADR 0023, AGENTS.md): copied into our storage through `ImageCache.logo` (context.dev
 * when its key is set, else the favicon), never hotlinked, and written to `vendor.logo` so they
 * sync. A copy runs after the write that set or changed a domain commits, off the request path; a
 * vendor whose domain changed meanwhile keeps waiting for its own copy.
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
  /** Vendors with a domain and no logo, newest first. */
  readonly missing: (limit: number) => Promise<readonly VendorLogoRow[]>;
}

export interface VendorLogoDeps {
  readonly store: VendorLogoStore;
  /** `ImageCache.logo`: the stored logo's URL, or null when none was found. */
  readonly logo: (website: string) => Promise<string | null>;
}

/** Gives a vendor with a domain and no logo its logo. Never throws: no logo shows initials. */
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
 * Gives vendors that have a domain but no logo theirs, one at a time, when the API starts:
 * vendors made before logos were copied, such as the phase 2 connection migration's. Never throws.
 */
export async function backfillVendorLogos(deps: VendorLogoDeps, limit = 500): Promise<void> {
  for (const row of await deps.store.missing(limit).catch(() => [])) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time, to go easy on the logo sources.
    await ensureVendorLogo(deps, row.workspaceId, row.id);
  }
}

export function pgVendorLogoStore(db: Db): VendorLogoStore {
  const Vendor = () => db.orm.public.Vendor;

  return {
    vendor: async (workspaceId, id) => {
      const row = await Vendor().where({ workspaceId, id }).first();

      return row ? { workspaceId, id, domain: row.domain, logo: row.logo } : null;
    },
    setLogo: async (workspaceId, id, domain, logo) => {
      await Vendor().where({ workspaceId, id, domain }).update({ logo, updatedAt: new Date() });
    },
    missing: async (limit) => {
      const rows = await Vendor()
        .where((row) => row.domain.isNotNull())
        .where((row) => row.logo.isNull())
        .where((row) => row.status.neq("archived"))
        .orderBy((row) => row.createdAt.desc())
        .limit(limit)
        .all();

      return rows.map((row) => ({
        workspaceId: row.workspaceId,
        id: row.id,
        domain: row.domain,
        logo: row.logo,
      }));
    },
  };
}
