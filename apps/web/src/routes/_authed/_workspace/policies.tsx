import { createFileRoute } from "@tanstack/react-router";

/**
 * Policies. The loader starts the policy syncs and the checks its Signed column counts as soon as
 * the route preloads (hover, predicted click), through dynamic imports so TanStack DB and Electric
 * stay out of the cold-entry bundle, and warms the templates New policy offers. The page is in
 * policies.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/policies")({
  loader: async ({ context: { session, queryClient } }) => {
    const workspaceId = session.session.activeOrganizationId;

    if (!workspaceId) return;

    const [policies, { personChecksCollection, peopleCollection }, { policyTemplatesQuery }] =
      await Promise.all([
        import("../../../lib/compliance/policies.ts"),
        import("../../../lib/compliance/people.ts"),
        import("../../../lib/compliance/policy-templates.ts"),
      ]);

    void queryClient.prefetchQuery(policyTemplatesQuery);
    void policies.policiesCollection(workspaceId).preload();
    void policies.policyControlsCollection(workspaceId).preload();
    // Signed counts come from the people's acknowledgement checks.
    void peopleCollection(workspaceId).preload();
    void personChecksCollection(workspaceId).preload();
  },
});
