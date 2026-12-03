import chevronDown16 from "@carbon/icons/es/chevron--down/16.js";
import { Card, CardTitle } from "@comp/ui/components/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@comp/ui/components/collapsible";
import { carbonIcon } from "@comp/ui/components/icon";
import { Progress } from "@comp/ui/components/progress";
import { Skeleton } from "@comp/ui/components/skeleton";
import type { ReactNode } from "react";

const ChevronIcon = carbonIcon(chevronDown16);

/** One framework's score, as Overview shows it (spec 4.3). */
export interface FrameworkScoreItem {
  readonly id: string;
  readonly name: string;
  /** 0 to 100, or null when nothing is scored ("No applicable requirements"). */
  readonly percent: number | null;
  readonly met: number;
  readonly scored: number;
}

/** How many cards show before "Show N more frameworks". */
const SHOWN = 3;

/**
 * The cards strip: three columns from 42rem of its own width, one below it. It is not a
 * `CardGrid`: the composer column is too narrow for its 30rem columns, so the strip keeps its
 * fixed three-slot design. More than three frameworks fold under a "Show N more" trigger whose
 * open state the app keeps per viewer.
 */
export function FrameworkScores({
  items,
  open,
  onOpenChange,
  onOpen,
  empty,
}: {
  items: readonly FrameworkScoreItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpen: (id: string) => void;
  /** Shown in place of the cards when there is no framework yet. */
  empty: ReactNode;
}) {
  if (items.length === 0) return <ScoreGrid>{empty}</ScoreGrid>;

  const first = items.slice(0, SHOWN);
  const rest = items.slice(SHOWN);

  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <div className="flex flex-col gap-2">
        <ScoreGrid>
          {first.map((item) => (
            <FrameworkScoreCard item={item} key={item.id} onOpen={() => onOpen(item.id)} />
          ))}
        </ScoreGrid>
        {rest.length > 0 ? (
          <>
            <CollapsibleContent data-slot="framework-scores-more">
              <ScoreGrid>
                {rest.map((item) => (
                  <FrameworkScoreCard item={item} key={item.id} onOpen={() => onOpen(item.id)} />
                ))}
              </ScoreGrid>
            </CollapsibleContent>
            <CollapsibleTrigger className="group/more mx-auto flex items-center gap-1 rounded-md px-2 py-1 text-muted-foreground text-sm outline-none transition-colors pointer-fine:hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
              {open
                ? "Show fewer"
                : `Show ${rest.length} more ${rest.length === 1 ? "framework" : "frameworks"}`}
              <ChevronIcon
                className="size-3.5 transition-transform group-data-[panel-open]/more:rotate-180"
                data-slot="framework-scores-chevron"
              />
            </CollapsibleTrigger>
          </>
        ) : null}
      </div>
    </Collapsible>
  );
}

function ScoreGrid({ children }: { children: ReactNode }) {
  return (
    <div className="@container/scores w-full">
      <div className="grid grid-cols-1 gap-2 @min-[42rem]/scores:grid-cols-3">{children}</div>
    </div>
  );
}

/**
 * One framework: its name, the score, "24 of 33 met" and a 2px bar. No colour for state. The
 * whole card is a button that opens the framework.
 */
export function FrameworkScoreCard({
  item,
  onOpen,
}: {
  item: FrameworkScoreItem;
  onOpen: () => void;
}) {
  return (
    <button
      aria-label={`${item.name}: ${item.percent === null ? "no applicable requirements" : `${item.percent}%`}`}
      className="min-w-0 rounded-xl text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
      onClick={onOpen}
      type="button"
    >
      <Card className="h-full transition-colors pointer-fine:hover:bg-accent/40" size="sm">
        <div className="flex min-w-0 flex-col gap-1 px-(--card-spacing)">
          <CardTitle>{item.name}</CardTitle>
          {item.percent === null ? (
            <span className="truncate text-muted-foreground">No applicable requirements</span>
          ) : (
            <>
              <span className="font-medium text-2xl tabular-nums">{`${item.percent}%`}</span>
              <span className="truncate text-muted-foreground tabular-nums">
                {`${item.met} of ${item.scored} met`}
              </span>
              <Progress
                aria-label={`${item.name} score`}
                className="pt-1 **:data-[slot=progress-track]:h-0.5"
                value={item.percent}
              />
            </>
          )}
        </div>
      </Card>
    </button>
  );
}

/** The empty strip's one card: a link to add a framework. The app passes its link as `render`. */
export function AddFrameworkCard({ children }: { children: ReactNode }) {
  return (
    <Card className="h-full transition-colors pointer-fine:hover:bg-accent/40" size="sm">
      <div className="flex min-w-0 flex-col gap-1 px-(--card-spacing)">{children}</div>
    </Card>
  );
}

/** Three cards' worth of skeleton while the frameworks sync; the composer never waits for it. */
export function FrameworkScoresSkeleton() {
  return (
    <ScoreGrid>
      {Array.from({ length: SHOWN }, (_, index) => (
        <Skeleton className="h-24 rounded-xl" key={index} />
      ))}
    </ScoreGrid>
  );
}
