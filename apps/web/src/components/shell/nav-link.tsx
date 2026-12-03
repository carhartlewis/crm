import { preloadDirectory } from "../../lib/workspace-directory.ts";
import {
  PreviewCard,
  PreviewCardContent,
  PreviewCardTrigger,
} from "@comp/ui/components/preview-card";
import { SidebarMenuButton, useSidebar } from "@comp/ui/components/sidebar";
import { Skeleton } from "@comp/ui/components/skeleton";
import { preloadable } from "@comp/ui/lib/preloadable";
import { ForesightManager, useForesight } from "@foresightjs/react";
import { Link, useRouter } from "@tanstack/react-router";
import { type ReactNode, Suspense, useState, useSyncExternalStore } from "react";
import type { Page } from "../../lib/pages.ts";
import { ariaKeyShortcuts, type Shortcut } from "../../lib/shortcuts.ts";
import { RowShortcut } from "./row-shortcut.tsx";
import { isReordering, subscribeReordering } from "./reorder.ts";

// ForesightJS tags tracked elements with data-active/data-status by default, which our sidebar
// styles read as "selected" (and which clobbers TanStack Router's data-status).
ForesightManager.instance.alterGlobalSettings({ setDataAttributes: false });

const PeekContent = preloadable(() => import("./peek-content.tsx"));

export interface NavLinkProps {
  readonly page: Page;
  readonly active: boolean;
  readonly shortcut: Shortcut | undefined;
  readonly userId: string;
  readonly workspaceId: string;
  /** Shown before the hotkey, such as the Tasks tab's count of open tasks. */
  readonly trailing?: ReactNode;
  /** More warm-up on hover and focus, such as Overview's chat session. */
  readonly onWarm?: () => void;
}

/**
 * A tab in the sidebar. ForesightJS predicts the click from pointer velocity and
 * preloads the route before it lands; hover or focus also warms the peek's chunk and the
 * workspace data, so the peek opens complete.
 */
export function NavLink({
  page,
  active,
  shortcut,
  userId,
  workspaceId,
  trailing,
  onWarm,
}: NavLinkProps) {
  const router = useRouter();

  const { elementRef } = useForesight<HTMLAnchorElement>({
    name: `nav:${page.id}`,
    hitSlop: 8,
    callback: () => router.preloadRoute({ to: page.to }),
  });

  const PageIcon = page.icon;
  const { rail } = useSidebar();
  const [peekOpen, setPeekOpen] = useState(false);
  const reordering = useSyncExternalStore(subscribeReordering, isReordering, () => false);

  // A drag captures the pointer, so the peek would never hear it leave: close it when one
  // starts, and don't let it reopen until the pointer comes back after the drop.
  if (reordering && peekOpen) setPeekOpen(false);

  const warm = () => {
    void PeekContent.preload();
    void preloadDirectory(workspaceId);
    onWarm?.();
  };

  return (
    <PreviewCard
      open={peekOpen && !reordering}
      onOpenChange={(open) => setPeekOpen(open && !isReordering())}
    >
      <SidebarMenuButton
        isActive={active}
        onPointerEnter={warm}
        onFocus={warm}
        aria-keyshortcuts={shortcut ? ariaKeyShortcuts(shortcut) : undefined}
        render={
          <PreviewCardTrigger render={<Link to={page.to} ref={elementRef} draggable={false} />} />
        }
      >
        <PageIcon />
        <span>{page.label}</span>
        {trailing}
        <RowShortcut shortcut={shortcut} />
      </SidebarMenuButton>
      {/* The rail's icons sit about 12px from its edge, so the peek clears the edge by as much. */}
      <PreviewCardContent sideOffset={rail ? 24 : undefined}>
        <Suspense fallback={<PeekSkeleton />}>
          <PeekContent page={page} shortcut={shortcut} userId={userId} workspaceId={workspaceId} />
        </Suspense>
      </PreviewCardContent>
    </PreviewCard>
  );
}

function PeekSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-hidden>
      <Skeleton className="h-4 w-1/3" />
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-6 w-1/2" />
    </div>
  );
}
