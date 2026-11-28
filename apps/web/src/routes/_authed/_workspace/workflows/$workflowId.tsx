import { createFileRoute } from "@tanstack/react-router";
import { workflowChatQuery, workflowDetailQuery } from "../../../../lib/workflows.ts";

/**
 * One workflow's editor (spec 8.2). The loader waits for the first sync of the workflows (with
 * their draft graphs, ADR 0042) and versions, the member's detail read and the chat with the
 * `workflows` agent, so hovering a workflow has them ready and the first paint shows the draft.
 * The other workflow syncs (runs, steps, batches) start alongside; the page shows them as they
 * arrive. The syncs and the canvas chunk load through dynamic imports, so TanStack DB and
 * `@xyflow/react` stay out of cold entry. The page is in $workflowId.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/workflows/$workflowId")({
  loader: async ({ context: { queryClient, session }, params }) => {
    const userId = session.user.id;
    const workspaceId = session.session.activeOrganizationId ?? "";

    void import("../../../../components/workflows/editor-preload.ts").then(
      ({ preloadWorkflowCanvas }) => preloadWorkflowCanvas(),
    );

    const synced = workspaceId
      ? import("../../../../lib/synced-workflows.ts").then((workflows) => {
          void workflows.preloadWorkflows(workspaceId, "all").catch(() => undefined);

          return Promise.all([
            workflows.workflowsCollection(workspaceId).preload(),
            workflows.workflowVersionsCollection(workspaceId).preload(),
          ]);
        })
      : undefined;

    await Promise.all([
      synced,
      queryClient.ensureQueryData(workflowDetailQuery(userId, workspaceId, params.workflowId)),
      queryClient.ensureQueryData(workflowChatQuery(userId, workspaceId, params.workflowId)),
    ]);
  },
});
