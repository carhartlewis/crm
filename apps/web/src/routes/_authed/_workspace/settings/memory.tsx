import { createFileRoute } from "@tanstack/react-router";

/** The workspace's memory graph. The page is in memory.lazy.tsx. */
export const Route = createFileRoute("/_authed/_workspace/settings/memory")({
  loader: ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId ?? "";

    // The graph draws the synced copy (ADR 0037): start its sync while the page chunk loads,
    // through a dynamic import so TanStack DB stays out of cold entry. A failed start only skips
    // the head start: the page's own subscription starts the sync and shows its skeleton.
    void import("../../../../lib/memory-sync.ts")
      .then(({ preloadMemory }) => preloadMemory(workspaceId))
      .catch(() => undefined);

    return import("../../../../lib/workspace-directory.ts").then(({ directoryCollection }) =>
      directoryCollection(workspaceId).preload(),
    );
  },
});
