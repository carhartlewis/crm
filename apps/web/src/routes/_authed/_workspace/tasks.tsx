import { createFileRoute } from "@tanstack/react-router";

/**
 * Tasks. The loader starts the task sync, and the controls and frameworks its columns join as soon
 * as the route preloads (hover, predicted click), through dynamic imports so TanStack DB and
 * Electric stay out of the cold-entry bundle. The page is in tasks.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/tasks")({
  loader: async ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId;

    if (!workspaceId) return;

    const [{ tasksCollection }, frameworks] = await Promise.all([
      import("../../../lib/compliance/tasks.ts"),
      import("../../../lib/compliance/frameworks.ts"),
    ]);

    void tasksCollection(workspaceId).preload();
    // The table shows each task's control and its frameworks.
    frameworks.preloadScores(workspaceId);
  },
});
