import { createFileRoute } from "@tanstack/react-router";

/**
 * Vendors. The loader starts the vendor and report syncs as soon as the route preloads (hover,
 * predicted click), through dynamic imports so TanStack DB and Electric stay out of the cold-entry
 * bundle. The page is in vendors.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/vendors")({
  loader: async ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId;

    if (!workspaceId) return;

    const { vendorsCollection, vendorDocumentsCollection } = await import(
      "../../../lib/compliance/vendors.ts"
    );

    void vendorsCollection(workspaceId).preload();
    void vendorDocumentsCollection(workspaceId).preload();
  },
});
