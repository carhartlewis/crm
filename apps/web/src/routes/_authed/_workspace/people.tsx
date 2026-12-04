import { createFileRoute } from "@tanstack/react-router";

/**
 * People. The loader starts the people, check and device syncs as soon as the route preloads
 * (hover, predicted click), through dynamic imports so TanStack DB and Electric stay out of the
 * cold-entry bundle; devices are for the person sheet's Devices tab. The page is in
 * people.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/people")({
  loader: async ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId;

    if (!workspaceId) return;

    const [{ peopleCollection, personChecksCollection }, { devicesCollection }] = await Promise.all(
      [import("../../../lib/compliance/people.ts"), import("../../../lib/compliance/devices.ts")],
    );

    void peopleCollection(workspaceId).preload();
    void personChecksCollection(workspaceId).preload();
    void devicesCollection(workspaceId).preload();
  },
});
