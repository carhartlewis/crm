import { createLazyFileRoute } from "@tanstack/react-router";
import { DeviceConnect } from "../../../components/devices/device-connect.tsx";
import { SettingsPage } from "../../../components/settings/settings-page.tsx";
import { parseConnectParams } from "../../../lib/device-connect.ts";

export const Route = createLazyFileRoute("/_authed/_workspace/device-connect")({
  component: DeviceConnectPage,
});

/** The agent's pairing request: connect this device to the viewer's person, or say why not. */
function DeviceConnectPage() {
  const { session } = Route.useRouteContext();
  const search = Route.useSearch();
  const workspaceId = session.session.activeOrganizationId ?? "";

  return (
    <SettingsPage title="Connect a device">
      <DeviceConnect
        key={workspaceId}
        request={parseConnectParams(search)}
        userId={session.user.id}
        workspaceId={workspaceId}
      />
    </SettingsPage>
  );
}
