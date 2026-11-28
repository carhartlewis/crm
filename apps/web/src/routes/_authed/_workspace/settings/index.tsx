import { createFileRoute } from "@tanstack/react-router";

/** Workspace settings: name and website. The page is in index.lazy.tsx. */
export const Route = createFileRoute("/_authed/_workspace/settings/")({
  loader: async ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId ?? "";

    // The Currency cards read synced rows; start them without holding the page.
    void import("../../../../lib/money.ts").then((money) =>
      Promise.all([
        money.workspaceSettingsCollection(workspaceId).preload(),
        money.exchangeRatesCollection(workspaceId).preload(),
      ]),
    );

    return await import("../../../../lib/workspace-directory.ts").then(({ directoryCollection }) =>
      directoryCollection(workspaceId).preload(),
    );
  },
});
