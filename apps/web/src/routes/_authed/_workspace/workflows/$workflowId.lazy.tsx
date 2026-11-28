import { createLazyFileRoute } from "@tanstack/react-router";
import { WorkflowEditor } from "../../../../components/workflows/editor-page.tsx";

export const Route = createLazyFileRoute("/_authed/_workspace/workflows/$workflowId")({
  component: WorkflowPage,
});

/** One workflow's editor, full size in the content area. */
function WorkflowPage() {
  const { workflowId } = Route.useParams();
  const { session } = Route.useRouteContext();

  return (
    <WorkflowEditor
      // Another workflow is another chat session and canvas: a fresh editor.
      key={workflowId}
      workflowId={workflowId}
      userId={session.user.id}
      workspaceId={session.session.activeOrganizationId ?? ""}
    />
  );
}
