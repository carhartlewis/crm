import { createFileRoute } from "@tanstack/react-router";

/**
 * Risks. The loader starts the risk and acceptance syncs as soon as the route preloads (hover,
 * predicted click), through dynamic imports so TanStack DB and Electric stay out of the cold-entry
 * bundle. The page is in risks.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/risks")({
  loader: async ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId;

    if (!workspaceId) return;

    const { risksCollection, riskAcceptancesCollection } = await import(
      "../../../lib/compliance/risks.ts"
    );

    void risksCollection(workspaceId).preload();
    void riskAcceptancesCollection(workspaceId).preload();
  },
});
