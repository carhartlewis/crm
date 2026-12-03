import { StackedCard } from "@comp/ui/components/card";
import { SidebarSlackCard } from "../connections/slack-card.tsx";
import { GoogleMailCard } from "../connections/google-mail-card.tsx";
import plug from "@carbon/icons/es/plug/16.js";
import { buttonVariants } from "@comp/ui/components/button";
import { carbonIcon } from "@comp/ui/components/icon";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarView,
  useSidebar,
} from "@comp/ui/components/sidebar";
import { preloadable } from "@comp/ui/lib/preloadable";
import { Link } from "@tanstack/react-router";
import { Suspense } from "react";
import { prewarmChat } from "../../lib/chat-api.ts";
import { haptic } from "../../lib/haptics.ts";
import { useShownPathname } from "../../lib/shown-path.ts";
import { isSettingsPath } from "../../lib/settings.ts";
import { shortcuts } from "../../lib/shortcuts.ts";
import { CompLogo } from "../brand.tsx";
import { HotkeyTooltip } from "../hotkey-tooltip.tsx";
import { SettingsNav } from "../settings/settings-nav.tsx";
import { NavSection } from "./nav-section.tsx";
import { PinnedNav } from "./pinned-nav.tsx";
import { SidebarToggle, trafficLights } from "./sidebar-toggle.tsx";
import { UpdateButton } from "./update-button.tsx";
import { SearchButton, TitleBarControls } from "./title-bar.tsx";
import { WorkspaceMenu } from "./workspace-menu.tsx";

const ConnectionsIcon = carbonIcon(plug);

// Pinned chats, Folders and Recents read synced data: their own chunk. It is
// the sidebar's main content, so it starts loading with the shell, not on idle.
const ChatNav = preloadable(() => import("./chat-nav.tsx"));

void ChatNav.preload();

export interface AppSidebarProps {
  readonly userId: string;
  readonly workspaceId: string;
  readonly onSearch: () => void;
  readonly onSearchIntent: () => void;
}

export function AppSidebar({ userId, workspaceId, onSearch, onSearchIntent }: AppSidebarProps) {
  const pathname = useShownPathname();
  const inSettings = isSettingsPath(pathname);
  const { rail, railControls } = useSidebar();

  return (
    <>
      <Sidebar variant="inset">
        {rail ? (
          // Closed: the icons alone. One Sidebar stays mounted, so going between icons and wide
          // animates its width.
          <RailContent
            userId={userId}
            workspaceId={workspaceId}
            inSettings={inSettings}
            // In a narrow window the toggle and search move here from the page header.
            controls={railControls ? { onSearch, onSearchIntent } : undefined}
          />
        ) : (
          <WideContent
            userId={userId}
            workspaceId={workspaceId}
            inSettings={inSettings}
            onSearch={onSearch}
            onSearchIntent={onSearchIntent}
          />
        )}
        <SidebarRail onHaptic={haptic} />
      </Sidebar>
    </>
  );
}

interface WideContentProps extends AppSidebarProps {
  readonly inSettings: boolean;
}

function WideContent({
  userId,
  workspaceId,
  inSettings,
  onSearch,
  onSearchIntent,
}: WideContentProps) {
  return (
    <SidebarView view="wide">
      {/* Its row is centered 30px from the window top: the traffic lights' and page title's line. */}
      <SidebarHeader className="app-region-drag">
        <div className="flex h-7 items-center justify-between">
          {/* As in T3 Code: the toggle follows the traffic lights (under them on the rail). */}
          <div
            data-clear-traffic-lights={trafficLights || undefined}
            className="data-clear-traffic-lights:pl-16"
          >
            <SidebarToggle />
          </div>
          <TitleBarControls onSearch={onSearch} onSearchIntent={onSearchIntent} />
        </div>
        <HotkeyTooltip shortcut={shortcuts.newChat} side="right">
          {/* A link styled as a button: it navigates, so it keeps the link role. */}
          <Link
            to="/"
            className={buttonVariants({
              variant: "outline",
              className: "app-region-no-drag w-full",
            })}
            // A session is made ready while the pointer travels; the first answer comes sooner.
            onPointerEnter={() => prewarmChat()}
            onFocus={() => prewarmChat()}
          >
            <CompLogo />
            Ask Comp AI
          </Link>
        </HotkeyTooltip>
      </SidebarHeader>
      <SidebarContent className="overscroll-contain">
        {inSettings ? (
          <SettingsNav />
        ) : (
          <Suspense
            fallback={
              <NavSection userId={userId} section="pinned" label="Pinned" collapsible={false}>
                <PinnedNav userId={userId} workspaceId={workspaceId} />
              </NavSection>
            }
          >
            <ChatNav key={workspaceId} userId={userId} workspaceId={workspaceId} />
          </Suspense>
        )}
      </SidebarContent>
      <SidebarFooter>
        <div className="not-has-data-[slot=card-content]:hidden">
          <StackedCard beam="continuous" size="sm">
            <GoogleMailCard workspaceId={workspaceId} sidebar={{ userId, workspaceId }} />
            <SidebarSlackCard userId={userId} workspaceId={workspaceId} />
          </StackedCard>
        </div>
        {/* Settings has its own Connections row in SettingsNav. */}
        {inSettings ? null : (
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton render={<Link to="/settings/connections" />}>
                <ConnectionsIcon />
                <span>Connections</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        )}
        <UpdateButton />
        <WorkspaceMenu workspaceId={workspaceId} />
      </SidebarFooter>
    </SidebarView>
  );
}

/**
 * The icon rail, the closed sidebar on every desktop page: New chat, the pinned pages (or settings'
 * pages) and the footer, each an icon with its name in a tooltip or peek, in the page's colour so
 * the window reads as one surface. The toggle, search, back and forward lead the page header
 * (page-header.tsx); in a narrow window the toggle and search sit at the rail's top instead, and
 * back and forward stay on ⌘[ and ⌘] (ADR 0036). ⌘B widens it. Pinned pages don't reorder here: that saves through the chat
 * nav, in the wide sidebar.
 */
function RailContent({
  userId,
  workspaceId,
  inSettings,
  controls,
}: {
  userId: string;
  workspaceId: string;
  inSettings: boolean;
  controls: { onSearch: () => void; onSearchIntent: () => void } | undefined;
}) {
  return (
    <SidebarView view="rail">
      <SidebarHeader className="items-center">
        {controls && (
          <div className="flex flex-col items-center gap-0.5">
            <SidebarToggle />
            <SearchButton {...controls} named />
          </div>
        )}
        <HotkeyTooltip shortcut={shortcuts.newChat} side="right" label="Ask Comp AI">
          <Link
            to="/"
            aria-label="Ask Comp AI"
            className={buttonVariants({
              variant: "outline",
              size: "icon",
              className: "app-region-no-drag",
            })}
            onPointerEnter={() => prewarmChat()}
            onFocus={() => prewarmChat()}
          >
            <CompLogo />
          </Link>
        </HotkeyTooltip>
      </SidebarHeader>
      <SidebarContent className="overscroll-contain">
        {inSettings ? (
          <SettingsNav />
        ) : (
          // Pinned chats, folders and recents have no icons: they come back with ⌘B.
          <NavSection userId={userId} section="pinned" label="Pinned" collapsible={false}>
            <PinnedNav userId={userId} workspaceId={workspaceId} />
          </NavSection>
        )}
      </SidebarContent>
      <SidebarFooter>
        {inSettings ? null : (
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton tooltip="Connections" render={<Link to="/settings/connections" />}>
                <ConnectionsIcon />
                <span>Connections</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        )}
        <UpdateButton />
        <WorkspaceMenu workspaceId={workspaceId} />
      </SidebarFooter>
    </SidebarView>
  );
}
