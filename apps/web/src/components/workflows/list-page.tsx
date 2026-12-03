import { Button } from "@comp/ui/components/button";
import {
  PageShell,
  PageShellActions,
  PageShellContent,
  PageShellHeading,
  PageShellTitle,
} from "@comp/ui/patterns/page-shell";
import { useRouter } from "@tanstack/react-router";
import { pageById } from "../../lib/pages.ts";
import { shortcuts } from "../../lib/shortcuts.ts";
import { HotkeyTooltip } from "../hotkey-tooltip.tsx";
import { WorkspacePageHeader } from "../shell/page-header.tsx";
import { WorkflowsTable } from "./list-table.tsx";

/**
 * The Workflows page (spec 8.8): the title, New workflow with its hotkey (⌥⇧W, global), and the
 * table, keyed by workspace so a switch starts with a fresh selection and position.
 */
export function WorkflowsListPage({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const router = useRouter();

  return (
    <PageShell contained>
      <WorkspacePageHeader>
        <PageShellHeading>
          <PageShellTitle>{pageById("workflows").label}</PageShellTitle>
        </PageShellHeading>
        <PageShellActions>
          <HotkeyTooltip shortcut={shortcuts.newWorkflow} side="left">
            <Button
              onClick={() => void router.navigate({ to: "/workflows/new" })}
              onFocus={() => void router.preloadRoute({ to: "/workflows/new" }).catch(() => {})}
              onPointerEnter={() =>
                void router.preloadRoute({ to: "/workflows/new" }).catch(() => {})
              }
              size="sm"
            >
              New workflow
            </Button>
          </HotkeyTooltip>
        </PageShellActions>
      </WorkspacePageHeader>
      <PageShellContent>
        <WorkflowsTable key={workspaceId} userId={userId} workspaceId={workspaceId} />
      </PageShellContent>
    </PageShell>
  );
}
