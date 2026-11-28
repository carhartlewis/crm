import { createLazyFileRoute } from "@tanstack/react-router";
import { WorkflowsListPage } from "../../../../components/workflows/list-page.tsx";

export const Route = createLazyFileRoute("/_authed/_workspace/workflows/")({
  component: Workflows,
});

/** The workspace's workflows (spec 8.8). The syncs start in `route.tsx`. */
function Workflows() {
  const { session } = Route.useRouteContext();
  const workspaceId = session.session.activeOrganizationId ?? "";

  return <WorkflowsListPage userId={session.user.id} workspaceId={workspaceId} />;
}
