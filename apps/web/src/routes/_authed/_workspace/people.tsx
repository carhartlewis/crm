import { createFileRoute } from "@tanstack/react-router";

/**
 * People. The loader starts the people and check syncs as soon as the route preloads (hover,
 * predicted click), through dynamic imports so TanStack DB and Electric stay out of the cold-entry
 * bundle. The page is in people.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/people")({
  loader: async ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId;

    if (!workspaceId) return;

    const { peopleCollection, personChecksCollection } = await import(
      "../../../lib/compliance/people.ts"
    );

    void peopleCollection(workspaceId).preload();
    void personChecksCollection(workspaceId).preload();
  },
});
