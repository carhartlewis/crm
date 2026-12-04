import { createFileRoute } from "@tanstack/react-router";

/**
 * Risks. The loader starts the risk, acceptance and pentest run syncs as soon as the route
 * preloads (hover, predicted click), through dynamic imports so TanStack DB and Electric stay out
 * of the cold-entry bundle. The page and its Pentests view are in risks.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/risks")({
  loader: async ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId;

    if (!workspaceId) return;

    const [{ risksCollection, riskAcceptancesCollection }, { pentestRunsCollection }] =
      await Promise.all([
        import("../../../lib/compliance/risks.ts"),
        import("../../../lib/compliance/pentests.ts"),
      ]);

    void risksCollection(workspaceId).preload();
    void riskAcceptancesCollection(workspaceId).preload();
    void pentestRunsCollection(workspaceId).preload();
  },
});
