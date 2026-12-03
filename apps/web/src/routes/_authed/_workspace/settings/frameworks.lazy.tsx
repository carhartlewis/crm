import { createLazyFileRoute } from "@tanstack/react-router";
import { FrameworksSettings } from "../../../../components/frameworks/frameworks-settings.tsx";
import { SettingsPage } from "../../../../components/settings/settings-page.tsx";

export const Route = createLazyFileRoute("/_authed/_workspace/settings/frameworks")({
  component: Frameworks,
});

/** The frameworks a workspace adopts, their order, profiles and scores. */
function Frameworks() {
  const { session } = Route.useRouteContext();
  const workspaceId = session.session.activeOrganizationId ?? "";

  return (
    <SettingsPage title="Frameworks">
      <FrameworksSettings key={workspaceId} userId={session.user.id} workspaceId={workspaceId} />
    </SettingsPage>
  );
}
