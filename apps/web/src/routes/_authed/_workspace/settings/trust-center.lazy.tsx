import { createLazyFileRoute } from "@tanstack/react-router";
import { SettingsPage } from "../../../../components/settings/settings-page.tsx";
import { TrustCenterSettings } from "../../../../components/trust-center/trust-center-settings.tsx";

export const Route = createLazyFileRoute("/_authed/_workspace/settings/trust-center")({
  component: TrustCenter,
});

/** What the trust center shows: its claims, subprocessors and policies, and Publish. */
function TrustCenter() {
  const { session } = Route.useRouteContext();
  const workspaceId = session.session.activeOrganizationId ?? "";

  return (
    <SettingsPage title="Trust center">
      <TrustCenterSettings key={workspaceId} userId={session.user.id} workspaceId={workspaceId} />
    </SettingsPage>
  );
}
