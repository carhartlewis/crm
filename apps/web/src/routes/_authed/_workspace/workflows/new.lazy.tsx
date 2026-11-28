import { createLazyFileRoute } from "@tanstack/react-router";
import { NewWorkflowPage } from "../../../../components/workflows/new-workflow.tsx";

export const Route = createLazyFileRoute("/_authed/_workspace/workflows/new")({
  component: NewWorkflow,
});

/** New workflow (spec 8.2): a heading and the composer. Opens from anywhere with ⌥⇧W. */
function NewWorkflow() {
  const { session } = Route.useRouteContext();
  const workspaceId = session.session.activeOrganizationId ?? "";

  return <NewWorkflowPage key={workspaceId} workspaceId={workspaceId} />;
}
