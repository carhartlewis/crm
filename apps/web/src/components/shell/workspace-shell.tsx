import { SidebarInset, SidebarProvider } from "@comp/ui/components/sidebar";
import { TooltipProvider } from "@comp/ui/components/tooltip";
import { useMountEffect } from "@comp/ui/hooks/use-mount-effect";
import { whenIdle } from "@comp/ui/lib/when-idle";
import { preloadable } from "@comp/ui/lib/preloadable";
import { Outlet, useRouterState } from "@tanstack/react-router";
import { parseAsBoolean, parseAsString, useQueryStates } from "nuqs";
import { NuqsAdapter } from "nuqs/adapters/tanstack-router";
import { useMutation } from "@tanstack/react-query";
import { Suspense, useState } from "react";
import { refreshMemoryFactsMutation } from "../../lib/memory.ts";
import { AppSidebar } from "./app-sidebar.tsx";
import { CreateSheets } from "./create-sheets.tsx";
import { RecordRuns } from "../workflows/list-record-runs.tsx";
import { RecordSheets } from "./record-sheets.tsx";
import { Shortcuts } from "./shortcuts.tsx";
import { SigninLostNotifier } from "../browser-signins/signin-lost-notifier.tsx";
import { TitleBarContext } from "./page-header.tsx";

import { useRecordStack } from "../../lib/records.ts";

const PolicyWorkspace = preloadable(() => import("../policies/policy-workspace.tsx"));
const CommandPalette = preloadable(() => import("./command-palette.tsx"));

export interface WorkspaceShellProps {
  readonly userId: string;
  readonly workspaceId: string;
}

/** The signed-in frame: sidebar, the page, ⌘K and the global shortcuts. */
export function WorkspaceShell(props: WorkspaceShellProps) {
  return (
    <NuqsAdapter>
      <WorkspaceFrame {...props} />
    </NuqsAdapter>
  );
}

function WorkspaceFrame({ userId, workspaceId }: WorkspaceShellProps) {
  const [{ browser, artifact }] = useQueryStates({
    browser: parseAsBoolean,
    artifact: parseAsString,
  });

  const stack = useRecordStack();
  const policy = stack.entries.findLast((entry) => entry.kind === "policy");
  const [paletteOpen, setPaletteOpen] = useState(false);

  // The workflow editor needs the whole width: its sidebar is the rail (ADR 0035).
  const focus = useRouterState({
    select: (state) =>
      state.matches.some((match) => match.routeId === "/_authed/_workspace/workflows/$workflowId"),
  });

  const refreshFacts = useMutation(refreshMemoryFactsMutation);

  // Opening ⌘K asks the API to refresh stale fact copies; they arrive through sync while you type.
  const openPalette = () => {
    setPaletteOpen(true);

    if (!refreshFacts.isPending) refreshFacts.mutate();
  };

  const togglePalette = () => (paletteOpen ? setPaletteOpen(false) : openPalette());

  // The palette is keyboard-first: have its chunk ready before anyone presses ⌘K.
  useMountEffect(() => whenIdle(() => void CommandPalette.preload()));

  // Tooltips and URL state (nuqs: ?sheet=…, filters) are only used in here; providing them at
  // the root would put their code in the cold-entry bundle.
  return (
    <TooltipProvider>
      <SidebarProvider focus={focus || Boolean(policy || browser || artifact)}>
        <AppSidebar
          userId={userId}
          workspaceId={workspaceId}
          onSearch={openPalette}
          onSearchIntent={() => void CommandPalette.preload()}
        />
        <SidebarInset className="min-w-0">
          <TitleBarContext
            value={{
              onSearch: openPalette,
              onSearchIntent: () => void CommandPalette.preload(),
            }}
          >
            {policy ? (
              <Suspense fallback={null}>
                <PolicyWorkspace
                  key={policy.id}
                  record={policy}
                  close={stack.pop}
                  setTab={stack.setTab}
                  userId={userId}
                  workspaceId={workspaceId}
                />
              </Suspense>
            ) : (
              <Outlet />
            )}
          </TitleBarContext>
        </SidebarInset>
        <CreateSheets userId={userId} workspaceId={workspaceId} />
        <RecordSheets userId={userId} workspaceId={workspaceId} />
        <RecordRuns workspaceId={workspaceId} />
        <Shortcuts userId={userId} togglePalette={togglePalette} />
        <SigninLostNotifier key={workspaceId} userId={userId} workspaceId={workspaceId} />
        {paletteOpen && (
          <Suspense fallback={null}>
            <CommandPalette
              open
              onOpenChange={setPaletteOpen}
              userId={userId}
              workspaceId={workspaceId}
            />
          </Suspense>
        )}
      </SidebarProvider>
    </TooltipProvider>
  );
}
