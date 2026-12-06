/** The Postgres adapter of `VendorLogoStore`. */
import type { Db } from "@comp/core/db";
import { DateTime, Effect } from "effect";
import { storeCall } from "../../platform/failures.ts";
import type { VendorLogoStoreService } from "./vendor-logos-store.ts";

export function pgVendorLogoStore(db: Db): VendorLogoStoreService {
  const Vendor = () => db.orm.public.Vendor;

  return {
    vendor: (workspaceId, id) =>
      storeCall("vendors.logoRow", async () => {
        const row = await Vendor().where({ workspaceId, id }).first();

        return row ? { workspaceId, id, domain: row.domain, logo: row.logo } : null;
      }),
    setLogo: (workspaceId, id, domain, logo) =>
      Effect.flatMap(DateTime.nowAsDate, (updatedAt) =>
        storeCall("vendors.setLogo", async () => {
          await Vendor().where({ workspaceId, id, domain }).update({ logo, updatedAt });
        }),
      ),
    missing: (limit) =>
      storeCall("vendors.missingLogos", async () => {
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
      }),
  };
}
