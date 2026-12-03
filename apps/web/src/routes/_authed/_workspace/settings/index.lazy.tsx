import { useWorkspaces } from "../../../../lib/workspace-directory.ts";
import { createLazyFileRoute } from "@tanstack/react-router";
import { SettingsPage } from "../../../../components/settings/settings-page.tsx";
import { WorkspaceSettings } from "../../../../components/settings/workspace-settings.tsx";

export const Route = createLazyFileRoute("/_authed/_workspace/settings/")({
  component: WorkspaceGeneral,
});

/** The workspace's name and website, shared by every member. */
function WorkspaceGeneral() {
  const { session } = Route.useRouteContext();
  const workspaceId = session.session.activeOrganizationId ?? "";
  const workspace = useWorkspaces(workspaceId).find((row) => row.id === workspaceId);

  if (!workspace) return null;

  return (
    <SettingsPage title="General">
      <WorkspaceSettings
        key={workspace.id}
        workspace={{
          id: workspace.id,
          name: workspace.name,
          website: String(workspace.website ?? ""),
          logo: workspace.logo ?? null,
        }}
      />
    </SettingsPage>
  );
}
