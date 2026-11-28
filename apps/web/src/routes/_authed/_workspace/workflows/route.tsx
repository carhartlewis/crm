import { createFileRoute } from "@tanstack/react-router";

/**
 * Workflows (spec 8, ADR 0038): the list (`index.lazy.tsx`), New workflow (`new.lazy.tsx`) and the
 * editor (`$workflowId`). The loader starts the workflow, trigger and run syncs as soon as the
 * route preloads (hover, predicted click), through a dynamic import so TanStack DB and Electric
 * stay out of cold entry. Started, not awaited: the pages read synced rows as they arrive.
 */
export const Route = createFileRoute("/_authed/_workspace/workflows")({
  loader: ({ context: { session } }) => {
    const workspaceId = session.session.activeOrganizationId;

    if (!workspaceId) return;

    void import("../../../../lib/synced-workflows.ts").then(({ preloadWorkflows }) =>
      preloadWorkflows(workspaceId, "list"),
    );
  },
});
