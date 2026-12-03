import sidePanelClose from "@carbon/icons/es/side-panel--close/16.js";
import openPanelLeft from "@carbon/icons/es/open-panel--left/16.js";
import { desktopBridge } from "@comp/core/desktop";
import { Button } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";
import { useSidebar } from "@comp/ui/components/sidebar";
import { shortcuts } from "../../lib/shortcuts.ts";
import { HotkeyTooltip } from "../hotkey-tooltip.tsx";

const CloseIcon = carbonIcon(sidePanelClose);

// Closed: the plain sidebar glyph (a box with a left panel), as in Glass.
const OpenIcon = carbonIcon(openPanelLeft);

// The macOS desktop window draws its traffic lights in the top-left corner.
export const trafficLights = desktopBridge()?.platform === "darwin";

/**
 * Widens the sidebar or closes it to the icon rail (⌘B); at phone widths, opens or hides its
 * sheet. It follows the traffic lights: in the sidebar's top row (under them on the rail), or
 * leading the page header at phone widths. The icon shows what a click will do.
 */
export function SidebarToggle() {
  const { state, openMobile, isMobile, toggleSidebar } = useSidebar();
  const expanded = isMobile ? openMobile : state === "expanded";
  const ToggleIcon = expanded ? CloseIcon : OpenIcon;

  return (
    <HotkeyTooltip
      shortcut={shortcuts.sidebar}
      // On the rail it is an icon among icons: name it.
      label={state === "collapsed" && !isMobile ? "Expand sidebar" : undefined}
    >
      {/* No aria-expanded: the ghost button tints itself for it, and the label carries the state. */}
      <Button
        variant="ghost"
        size="icon-sm"
        className="app-region-no-drag"
        aria-label={expanded ? "Collapse sidebar" : "Expand sidebar"}
        onClick={toggleSidebar}
      >
        <ToggleIcon />
      </Button>
    </HotkeyTooltip>
  );
}
