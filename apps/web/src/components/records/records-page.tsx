import { Button } from "@comp/ui/components/button";
import {
  PageShell,
  PageShellActions,
  PageShellContent,
  PageShellHeading,
  PageShellTitle,
} from "@comp/ui/patterns/page-shell";
import { useSuspenseQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { type CreateKind, useOpenCreate } from "../../lib/create-sheet.ts";
import { sessionQuery } from "../../lib/session.ts";
import { type Shortcut, shortcuts } from "../../lib/shortcuts.ts";
import { HotkeyTooltip } from "../hotkey-tooltip.tsx";
import { WorkspacePageHeader } from "../shell/page-header.tsx";

const CREATE_SHORTCUTS = {
  task: shortcuts.newTask,
  person: shortcuts.newPerson,
  policy: shortcuts.newPolicy,
  vendor: shortcuts.newVendor,
  risk: shortcuts.newRisk,
} as const satisfies Record<CreateKind, Shortcut>;

/**
 * A record list page (Tasks, People, Policies, Vendors, Risks): the title, the New button with
 * its hotkey and the table, keyed by workspace so a switch starts fresh.
 */
export function RecordsPage({
  title,
  create,
  createLabel,
  children,
}: {
  title: string;
  create: CreateKind;
  createLabel: string;
  children: (workspaceId: string, userId: string) => ReactNode;
}) {
  const { data: current } = useSuspenseQuery(sessionQuery);
  const workspaceId = current?.session.activeOrganizationId;
  const openCreate = useOpenCreate();

  return (
    <PageShell contained>
      <WorkspacePageHeader>
        <PageShellHeading>
          <PageShellTitle>{title}</PageShellTitle>
        </PageShellHeading>
        <PageShellActions>
          <HotkeyTooltip shortcut={CREATE_SHORTCUTS[create]} side="left">
            <Button onClick={() => void openCreate(create)} size="sm">
              {createLabel}
            </Button>
          </HotkeyTooltip>
        </PageShellActions>
      </WorkspacePageHeader>
      <PageShellContent>
        {workspaceId && current ? (
          <div className="animate-enter flex min-h-0 flex-1 flex-col" key={workspaceId}>
            {children(workspaceId, current.user.id)}
          </div>
        ) : null}
      </PageShellContent>
    </PageShell>
  );
}
