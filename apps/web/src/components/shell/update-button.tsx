import restart from "@carbon/icons/es/restart/16.js";
import { carbonIcon } from "@comp/ui/components/icon";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@comp/ui/components/sidebar";
import { installDesktopUpdate, useDesktopUpdate } from "../../lib/desktop-updates.ts";

const RestartIcon = carbonIcon(restart);

/**
 * "Restart to update" in the sidebar footer once a desktop update has downloaded (as in T3 Code).
 * Ignored, it installs the next time the app quits.
 */
export function UpdateButton() {
  const update = useDesktopUpdate();

  if (update?.status !== "downloaded") return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton
          tooltip={`Restart to update to ${update.version}`}
          onClick={installDesktopUpdate}
        >
          <RestartIcon />
          <span>Restart to update</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
