import { useSidebar } from "@comp/ui/components/sidebar";
import { PageShellHeader } from "@comp/ui/patterns/page-shell";
import { createContext, type ReactNode, use } from "react";
import { SidebarToggle, trafficLights } from "./sidebar-toggle.tsx";
import { TitleBarControls, type TitleBarControlsProps } from "./title-bar.tsx";

/** The shell's title-bar actions (⌘K search), for page headers to render. */
export const TitleBarContext = createContext<TitleBarControlsProps>({
  onSearch: () => undefined,
  onSearchIntent: () => undefined,
});

/**
 * A workspace page's header: the vms.dev page title row, which is also the window's title bar
 * (a drag area). Beside the icon rail (the closed sidebar), and at phone widths where the sidebar
 * hides in a sheet, the toggle, search, back and forward lead it, on the traffic lights' line.
 * With the wide sidebar they live in its top row; in a narrow window the rail holds the toggle and
 * search, so the page keeps its full width.
 */
export function WorkspacePageHeader({ children }: { children: ReactNode }) {
  const { isMobile, rail, railControls } = useSidebar();
  const controls = use(TitleBarContext);

  return (
    <PageShellHeader
      className="app-region-drag"
      leading={
        // In a narrow window the rail holds the toggle and search instead (app-sidebar.tsx).
        (isMobile || (rail && !railControls)) && (
          // Beside the 56px rail these sit 32px into the page, past the traffic lights; at phone
          // widths the header starts at the window's edge and clears them itself.
          <div
            data-clear-traffic-lights={(trafficLights && isMobile) || undefined}
            className="app-region-no-drag flex shrink-0 items-center gap-0.5 data-clear-traffic-lights:pl-16"
          >
            <SidebarToggle />
            <TitleBarControls {...controls} />
          </div>
        )
      }
    >
      {children}
    </PageShellHeader>
  );
}
