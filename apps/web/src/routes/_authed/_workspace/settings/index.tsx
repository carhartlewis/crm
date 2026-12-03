import { createFileRoute } from "@tanstack/react-router";

/** Workspace settings: name and website. The page is in index.lazy.tsx. */
export const Route = createFileRoute("/_authed/_workspace/settings/")({
  loader: ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId ?? "";

    return import("../../../../lib/workspace-directory.ts").then(({ directoryCollection }) =>
      directoryCollection(workspaceId).preload(),
    );
  },
});
