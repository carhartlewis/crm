import { SidebarMenu, SidebarMenuItem } from "@comp/ui/components/sidebar";
import { preloadable } from "@comp/ui/lib/preloadable";
import { Suspense } from "react";
import { prewarmChat } from "../../lib/chat-api.ts";
import { pageForPath, pages } from "../../lib/pages.ts";
import { useShownPathname } from "../../lib/shown-path.ts";
import { NavLink } from "./nav-link.tsx";

// The Tasks count reads the synced tasks: its own chunk, so TanStack DB stays out of the shell.
const TasksCount = preloadable(() => import("./tasks-count.tsx"));

void TasksCount.preload();

/**
 * The seven tabs (spec 4.2): Overview, Tasks, People, Policies, Vendors, Risks and Workflows.
 * Fixed: they never move or collapse. Overview is ⌥0 and the rest ⌥1 to ⌥6. Overview warms the
 * chat on hover and focus, as it is the new chat.
 */
export function TabNav({ userId, workspaceId }: { userId: string; workspaceId: string }) {
  const activeId = pageForPath(useShownPathname())?.id;

  return (
    <SidebarMenu aria-label="Tabs">
      {pages.map((page) => (
        <SidebarMenuItem key={page.id}>
          <NavLink
            active={page.id === activeId}
            onWarm={page.id === "overview" ? () => prewarmChat() : undefined}
            page={page}
            shortcut={page.shortcut}
            trailing={
              page.id === "tasks" ? (
                <Suspense fallback={null}>
                  <TasksCount userId={userId} workspaceId={workspaceId} />
                </Suspense>
              ) : undefined
            }
            userId={userId}
            workspaceId={workspaceId}
          />
        </SidebarMenuItem>
      ))}
    </SidebarMenu>
  );
}
