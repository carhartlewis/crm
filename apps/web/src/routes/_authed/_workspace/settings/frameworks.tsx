import { createFileRoute } from "@tanstack/react-router";

/**
 * Settings → Frameworks (spec 4.9). The loader fetches the supported frameworks and starts the
 * framework syncs, through dynamic imports so TanStack DB stays out of cold entry. The page is
 * in frameworks.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/settings/frameworks")({
  loader: async ({ context: { session, queryClient } }) => {
    const workspaceId = session.session.activeOrganizationId ?? "";
    const frameworks = await import("../../../../lib/compliance/frameworks.ts");

    frameworks.preloadScores(workspaceId);

    await Promise.all([
      queryClient.fetchQuery(frameworks.supportedFrameworksQuery),
      import("../../../../lib/workspace-directory.ts").then(({ directoryCollection }) =>
        directoryCollection(workspaceId).preload(),
      ),
    ]);
  },
});
