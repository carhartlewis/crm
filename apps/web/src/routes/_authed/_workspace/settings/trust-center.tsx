import { createFileRoute } from "@tanstack/react-router";

/**
 * Settings → Trust center (spec 9.7). The loader fetches the publish state and the content a
 * publish would show, and starts the claim, framework and control syncs, through dynamic
 * imports so TanStack DB stays out of cold entry. The page is in trust-center.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/settings/trust-center")({
  loader: async ({ context: { session, queryClient } }) => {
    const workspaceId = session.session.activeOrganizationId ?? "";

    const [trust, { frameworksCollection, controlsCollection }] = await Promise.all([
      import("../../../../lib/compliance/trust-center.ts"),
      import("../../../../lib/compliance/frameworks.ts"),
    ]);

    void trust.trustClaimsCollection(workspaceId).preload();
    void frameworksCollection(workspaceId).preload();
    void controlsCollection(workspaceId).preload();

    await Promise.all([
      queryClient.fetchQuery(trust.trustCenterQuery(workspaceId)),
      queryClient.fetchQuery(trust.trustContentQuery(workspaceId)),
      import("../../../../lib/workspace-directory.ts").then(({ directoryCollection }) =>
        directoryCollection(workspaceId).preload(),
      ),
    ]);
  },
});
