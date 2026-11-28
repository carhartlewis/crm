import { createFileRoute } from "@tanstack/react-router";
import { workflowChatQuery, workflowDetailQuery } from "../../../../lib/workflows.ts";

/**
 * One workflow's editor (spec 8.2). The loader reads the draft's graph and the member's chat with
 * the `workflows` agent before render, so hovering a workflow has them ready. The canvas chunk
 * and every workflow sync (steps and batches too) start alongside, through dynamic imports, so
 * `@xyflow/react` and TanStack DB stay out of cold entry. The page is in $workflowId.lazy.tsx.
 */
export const Route = createFileRoute("/_authed/_workspace/workflows/$workflowId")({
  loader: async ({ context: { queryClient, session }, params }) => {
    const userId = session.user.id;
    const workspaceId = session.session.activeOrganizationId ?? "";

    if (workspaceId) {
      void import("../../../../lib/synced-workflows.ts").then(({ preloadWorkflows }) =>
        preloadWorkflows(workspaceId, "all"),
      );
    }

    void import("../../../../components/workflows/editor-preload.ts").then(
      ({ preloadWorkflowCanvas }) => preloadWorkflowCanvas(),
    );

    await Promise.all([
      queryClient.ensureQueryData(workflowDetailQuery(userId, workspaceId, params.workflowId)),
      queryClient.ensureQueryData(workflowChatQuery(userId, workspaceId, params.workflowId)),
    ]);
  },
});
