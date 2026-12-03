import {
  AddFrameworkCard,
  FrameworkScores,
  FrameworkScoresSkeleton,
} from "@comp/ui/patterns/framework-scores";
import { Link } from "@tanstack/react-router";
import {
  setOverviewFrameworksOpen,
  useOverviewFrameworksOpen,
} from "../../lib/overview-frameworks.ts";
import { useOpenRecord } from "../../lib/records.ts";
import { useFrameworkScores } from "./use-scores.ts";

/**
 * Overview's framework cards above the chat (spec 4.3): each framework's live score, in the
 * order members set on Settings → Frameworks. Its own chunk, loaded in its own Suspense
 * boundary, so the composer never waits for it.
 */
export default function OverviewScores({
  userId,
  workspaceId,
}: {
  userId: string;
  workspaceId: string;
}) {
  const { scored, loading } = useFrameworkScores(workspaceId);
  const open = useOverviewFrameworksOpen(userId);
  const openRecord = useOpenRecord();

  if (loading && scored.length === 0) return <FrameworkScoresSkeleton />;

  return (
    <FrameworkScores
      empty={
        <Link
          className="min-w-0 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
          to="/settings/frameworks"
        >
          <AddFrameworkCard>
            <span className="truncate font-medium">Add a framework</span>
            <span className="truncate text-muted-foreground">
              Pick SOC 2, ISO 27001 or another framework to see your score.
            </span>
          </AddFrameworkCard>
        </Link>
      }
      items={scored.map(({ framework, score }) => ({
        id: framework.id,
        name: framework.name,
        percent: score.percent,
        met: score.met,
        scored: score.scored,
      }))}
      onOpen={(id) => void openRecord("framework", id)}
      onOpenChange={(next) => setOverviewFrameworksOpen(userId, next)}
      open={open}
    />
  );
}
