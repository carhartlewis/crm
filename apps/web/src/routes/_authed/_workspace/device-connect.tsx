import { createFileRoute } from "@tanstack/react-router";
import { connectSearch } from "../../../lib/device-connect.ts";

/**
 * Where the device agent sends its person to connect it (spec 9.6):
 * `/device-connect?challenge&state&port&name`. The loader waits for the people sync (a dynamic
 * import keeps TanStack DB out of cold entry), so the page knows at once whether the viewer can
 * enrol. The page is in device-connect.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/device-connect")({
  validateSearch: connectSearch,
  loader: async ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId;

    if (!workspaceId) return;

    const { peopleCollection } = await import("../../../lib/compliance/people.ts");

    await peopleCollection(workspaceId).preload();
  },
});
