import { AgentActivity } from "@comp/ui/components/agent-activity";
import type {
  AgentActivityView,
  AgentPageSize,
  AgentShotPreview,
  AgentThumbnail,
} from "@comp/ui/components/agent-activity-view";

/**
 * What the agent is doing (ADR 0065) over the page a pane shows. A cue plays only on the tab it
 * is for, or the one the agent just left, so a person looking at another tab sees none. A done
 * shot's thumbnail shows on its tab, or on the agent's tab once it has moved on. While the
 * agent waits for a sign-in, every cue hides and the chip asks for it instead.
 */
export function PaneActivity({
  activity,
  shownTab,
  waitingForSignin,
  agentTab,
  thumbnail,
  preview,
  size,
}: {
  activity: AgentActivityView | null;
  shownTab: string | undefined;
  waitingForSignin: boolean;
  /** The agent's tab now; the pane follows it. */
  agentTab?: string | undefined;
  /** The last done shot's thumbnail while it shows. */
  thumbnail?: AgentThumbnail | null | undefined;
  /** The thumbnail's image. */
  preview?: AgentShotPreview | null | undefined;
  /** The page's CSS size, which a shot's selection counts up to. */
  size?: AgentPageSize | undefined;
}) {
  const here =
    activity !== null &&
    shownTab !== undefined &&
    (activity.tab === shownTab || activity.from === shownTab);

  // A thumbnail stays while the agent moves on, to another page or a tab the pane follows it to.
  const watched = shownTab !== undefined && (thumbnail?.tab === shownTab || agentTab === shownTab);

  return (
    <AgentActivity
      activity={here ? activity : null}
      waitingForSignin={waitingForSignin}
      thumbnail={watched ? thumbnail : null}
      preview={preview}
      size={size}
    />
  );
}
