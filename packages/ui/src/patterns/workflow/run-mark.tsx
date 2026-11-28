import { cn } from "../../lib/utils";
import { Icon } from "../../components/icon";
import { Spinner } from "../../components/spinner";
import { DotMatrix } from "../dot-matrix";
import { useSecondClock } from "./clock";
import {
  isPending,
  RUN_EMPHASIS,
  RUN_STATE,
  type RunEmphasis,
  type RunDetail,
  runDetail,
  runWord,
} from "./run-state";
import type { NodeRunState, StepRunView } from "./types";

/** The icon takes the word's text colour; a shimmering word keeps a plain icon. */
const ICON_TONE: Readonly<Record<RunEmphasis, string>> = {
  muted: "text-muted-foreground",
  foreground: "text-foreground",
  strong: "text-foreground",
  shimmer: "text-foreground",
};

/** The state's icon alone, with no word: 14px, in the text colour. */
export function RunIcon({ state, className }: { state: NodeRunState; className?: string }) {
  const { icon } = RUN_STATE[state];

  if (icon === null) return null;

  if (icon === "spinner")
    return <Spinner aria-hidden aria-label={undefined} className={cn("size-3.5", className)} />;

  if (icon === "dot-matrix") return <DotMatrix decorative className={className} />;

  return <Icon icon={icon} className={cn("size-3.5", className)} />;
}

/**
 * A run state as an icon and a word (spec 8.1), never a filled badge or a tone.
 * Elapsed times tick from the one shared clock while the state can still
 * change. Not run is an `h-5` spacer with `spacer`, so a mark that arrives never
 * resizes its row; without it, Not run shows its word.
 */
export function RunMark({
  state,
  run,
  detail,
  spacer = false,
  className,
}: {
  state: NodeRunState;
  /** The step's run, for its queue place, elapsed time, duration and items. */
  run?: StepRunView;
  /** A detail to use instead of reading `run`. */
  detail?: RunDetail;
  /** Not run keeps an empty `h-5` place instead of its word (the canvas card). */
  spacer?: boolean;
  /** Layout only. */
  className?: string;
}) {
  const now = useSecondClock(isPending(state));

  if (state === "not_run" && spacer)
    return <span aria-hidden className={cn("h-5 shrink-0", className)} />;

  const meta = RUN_STATE[state];
  const word = runWord(state, detail ?? runDetail(run, now));

  return (
    <span
      className={cn(
        "flex h-5 min-w-0 shrink-0 items-center gap-1 text-xs tabular-nums select-none",
        className,
      )}
      data-slot="workflow-run-mark"
      data-state={state}
    >
      <span className={cn("flex shrink-0", ICON_TONE[meta.emphasis])}>
        <RunIcon state={state} />
      </span>
      <span className={cn("truncate", RUN_EMPHASIS[meta.emphasis])}>{word}</span>
    </span>
  );
}
