import { createFileRoute } from "@tanstack/react-router";

/**
 * Vendors. The loader starts the vendor, report, connection and finding syncs as soon as the
 * route preloads (hover, predicted click), through dynamic imports so TanStack DB and Electric
 * stay out of the cold-entry bundle. The page is in vendors.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/vendors")({
  loader: async ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId;

    if (!workspaceId) return;

    const [
      { vendorsCollection, vendorDocumentsCollection },
      { vendorFindingsCollection },
      { connectionsCollection },
    ] = await Promise.all([
      import("../../../lib/compliance/vendors.ts"),
      import("../../../lib/compliance/vendor-connections.ts"),
      import("../../../lib/connections.ts"),
    ]);

    void vendorsCollection(workspaceId).preload();
    void vendorDocumentsCollection(workspaceId).preload();
    void connectionsCollection(workspaceId).preload();
    void vendorFindingsCollection(workspaceId).preload();
  },
});
