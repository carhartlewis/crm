import arrowDown from "@carbon/icons/es/arrow--down/16.js";
import arrowLeft from "@carbon/icons/es/arrow--left/16.js";
import arrowRight from "@carbon/icons/es/arrow--right/16.js";
import arrowUp from "@carbon/icons/es/arrow--up/16.js";
import arrowsHorizontal from "@carbon/icons/es/arrows--horizontal/16.js";
import camera from "@carbon/icons/es/camera/16.js";
import checkmarkFilled from "@carbon/icons/es/checkmark--filled/16.js";
import launch from "@carbon/icons/es/launch/16.js";
import login from "@carbon/icons/es/login/16.js";
import time from "@carbon/icons/es/time/16.js";
import warning from "@carbon/icons/es/warning/16.js";
import { type CSSProperties, useState, type TransitionEvent } from "react";
import { cn } from "../lib/utils";
import type {
  AgentActivityView,
  AgentPageSize,
  AgentShotPreview,
  AgentThumbnail,
} from "./agent-activity-view";
import { useReducedMotion } from "./ai-elements/reduced-motion";
import { type CarbonIconDescriptor, Icon } from "./icon";

const SIGNIN_LABEL = "Waiting for you to sign in";

/** What the layer draws: the agent's current step, or the sign-in wait that hides it. */
type Scene =
  | { readonly signin: true }
  | { readonly signin: false; readonly view: AgentActivityView };

// One object, so the sign-in scene keeps its identity from render to render.
const SIGNIN: Scene = { signin: true };

const EDGE_CLASSES = {
  down: "inset-x-0 bottom-0 h-8 bg-linear-to-t",
  up: "inset-x-0 top-0 h-8 bg-linear-to-b",
  right: "inset-y-0 right-0 w-8 bg-linear-to-l",
  left: "inset-y-0 left-0 w-8 bg-linear-to-r",
} as const;

const SCROLL_ICONS = { down: arrowDown, up: arrowUp, right: arrowRight, left: arrowLeft } as const;

function chipIcon(view: AgentActivityView): CarbonIconDescriptor {
  if (view.kind === "shot") {
    if (!view.ended) {
      return camera;
    }

    return view.outcome === "failed" ? warning : checkmarkFilled;
  }

  if (view.kind === "navigate") {
    return launch;
  }

  if (view.kind === "scroll") {
    return SCROLL_ICONS[view.direction ?? "down"];
  }

  return view.kind === "tab" ? arrowsHorizontal : time;
}

/**
 * What the agent is doing in a browser pane (ADR 0065), drawn over the page beside AgentCursor:
 * a chip naming the step, and a cue for its kind. A shot dims the page and drags a selection open
 * with a crosshair, then flashes and slides in a thumbnail (see Shot). A navigation runs a load bar along the top, a scroll flashes the edge new content
 * enters from, and a tab change dims the page under a veil until the new tab has painted.
 *
 * The layer must cover the page exactly. It never takes input, and it is hidden from assistive
 * technology; a separate polite live region reads each chip's words once. The app owns the
 * timing (when a cue ends, how long its words stay): this draws `activity` as given, and fades
 * the last one out when it becomes null. While `waitingForSignin` is set, every cue hides and the
 * chip asks the person to sign in. `reducedMotion` defaults to the viewer's preference: it drops
 * the drag, the crosshair and the flash, and keeps the fades.
 */
export function AgentActivity({
  activity,
  waitingForSignin = false,
  reducedMotion,
  thumbnail,
  preview,
  size,
}: {
  activity: AgentActivityView | null;
  waitingForSignin?: boolean;
  reducedMotion?: boolean;
  /** The last done shot's thumbnail while it shows; the app keeps its time. */
  thumbnail?: AgentThumbnail | null | undefined;
  /** The thumbnail's image: shown only when its key is the thumbnail's. */
  preview?: AgentShotPreview | null | undefined;
  /** The page's CSS size, which a shot's selection counts up to. */
  size?: AgentPageSize | undefined;
}) {
  const prefersReduced = useReducedMotion();
  const reduced = reducedMotion ?? prefersReduced;

  const current: Scene | null = waitingForSignin
    ? SIGNIN
    : activity && { signin: false, view: activity };

  // The last scene stays drawn while it fades out, until its exit transition ends. A transition,
  // not keyframes, so a scene that comes back mid-fade (a step right after the last, which keeps
  // its chip) fades back in from where it is.
  const [last, setLast] = useState<Scene | null>(current);

  if (current !== null && !sameScene(current, last)) {
    setLast(current);
  }

  const shown = current ?? last;
  const leaving = current === null && last !== null;

  function onExit(event: TransitionEvent<HTMLDivElement>) {
    if (event.target === event.currentTarget && event.propertyName === "opacity" && leaving) {
      setLast(null);
    }
  }

  return (
    <div
      data-slot="agent-activity"
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
      style={{ containerType: "size" }}
    >
      {shown && (
        <div
          aria-hidden
          data-slot="agent-activity-layer"
          className={cn(
            "absolute inset-0 transition-opacity duration-150 ease-fade",
            leaving && "opacity-0",
          )}
          onTransitionEnd={onExit}
        >
          {shown.signin ? (
            <Chip chipKey="signin" label={SIGNIN_LABEL} icon={login} reduced={reduced} />
          ) : (
            <Cue view={shown.view} reduced={reduced} size={size} />
          )}
        </div>
      )}
      {/* Apart from the cue, so the agent's next step can't cut it short. */}
      {thumbnail && preview?.key === thumbnail.key && !waitingForSignin && (
        <Thumbnail
          key={thumbnail.key}
          url={preview.url}
          evidence={thumbnail.evidence}
          reduced={reduced}
        />
      )}
      <span data-slot="agent-activity-status" aria-live="polite" className="sr-only">
        {current?.signin === true && <Announcement key="signin" label={SIGNIN_LABEL} />}
        {current?.signin === false && current.view.chip && (
          <Announcement key={current.view.chipKey} label={current.view.label} />
        )}
      </span>
    </div>
  );
}

function sameScene(a: Scene, b: Scene | null) {
  if (b === null || a.signin !== b.signin) {
    return false;
  }

  return a.signin || (!b.signin && a.view === b.view);
}

/** The chip's first words for its key: a chip that only swaps its words is read once. */
function Announcement({ label }: { label: string }) {
  const [first] = useState(label);

  return first;
}

function Cue({
  view,
  reduced,
  size,
}: {
  view: AgentActivityView;
  reduced: boolean;
  size: AgentPageSize | undefined;
}) {
  return (
    <>
      <KindCue key={view.key} view={view} reduced={reduced} size={size} />
      {view.chip && (
        <Chip
          key={view.chipKey}
          chipKey={view.chipKey}
          label={view.label}
          icon={chipIcon(view)}
          late={view.delayChip}
          reduced={reduced}
        />
      )}
    </>
  );
}

/** The cue for one activity; keyed on the activity, so a new one restarts it. */
function KindCue({
  view,
  reduced,
  size,
}: {
  view: AgentActivityView;
  reduced: boolean;
  size: AgentPageSize | undefined;
}) {
  if (view.kind === "shot") {
    return <Shot view={view} reduced={reduced} size={size} />;
  }

  if (view.kind === "navigate") {
    return <LoadBar ended={view.ended} reduced={reduced} />;
  }

  if (view.kind === "scroll") {
    return (
      <div
        data-slot="agent-activity-edge"
        data-direction={view.direction ?? "down"}
        className={cn(
          "absolute animate-activity-edge from-foreground/10 to-transparent",
          EDGE_CLASSES[view.direction ?? "down"],
        )}
      />
    );
  }

  if (view.kind === "tab") {
    // A transition, so an end that lands mid-dim lifts from where the veil is.
    return (
      <div
        data-slot="agent-activity-veil"
        className={cn(
          "absolute inset-0 bg-background transition-opacity starting:opacity-0",
          view.ended ? "opacity-0 duration-180" : "opacity-50 duration-120",
        )}
      />
    );
  }

  return null;
}

/**
 * A shot, drawn the way a screenshot tool takes one: the page dims, a crosshair drags a clear
 * selection open with the page's size counting up beside it, and once the capture lands the
 * screen flashes and a thumbnail of the page slides in at the bottom left. A full-page shot's
 * selection is open at the bottom. A repeat shot skips the drag; so does reduced motion, which
 * also drops the flash and fades the thumbnail.
 */
function Shot({
  view,
  reduced,
  size,
}: {
  view: AgentActivityView;
  reduced: boolean;
  size: AgentPageSize | undefined;
}) {
  const drag = view.drag && !reduced;
  const done = view.ended && view.outcome !== "failed";
  const motion = shotMotion(view, drag, reduced);

  return (
    <>
      <div
        data-slot="agent-activity-scrim"
        data-full-page={view.fullPage || undefined}
        className={cn("absolute inset-0 bg-black/45", motion.scrim)}
      />
      <div
        data-slot="agent-activity-marquee"
        data-full-page={view.fullPage || undefined}
        className={cn(
          "absolute border-2 border-primary bg-primary/10",
          view.fullPage ? "inset-x-1.5 top-1.5 -bottom-px border-b-0" : "inset-1.5",
          motion.marquee,
        )}
      >
        <Handle className="-top-1 -left-1" />
        <Handle className="-top-1 -right-1" />
        {!view.fullPage && (
          <>
            <Handle className="-bottom-1 -left-1" />
            <Handle className="-right-1 -bottom-1" />
          </>
        )}
      </div>
      {/* Mounted for the whole cue: its own animation fades it out once the selection is drawn. */}
      {drag && (
        <div
          data-slot="agent-activity-cursor"
          className="absolute top-0 left-0 animate-activity-marquee-cursor"
        >
          <Crosshair />
          {(size || view.fullPage) && <PageSize size={size} fullPage={view.fullPage === true} />}
        </div>
      )}
      {done && !reduced && (
        <div
          data-slot="agent-activity-shutter"
          className="absolute inset-0 animate-activity-shutter bg-white"
        />
      )}
    </>
  );
}

function shotMotion(view: AgentActivityView, drag: boolean, reduced: boolean) {
  if (view.ended) {
    // A done shot's dim and selection leave once the flash has gone; a failed one, or any under
    // reduced motion, fades at once.
    const out =
      view.outcome === "failed" || reduced ? "animate-activity-out" : "animate-activity-shot-out";

    return { scrim: out, marquee: out };
  }

  if (reduced) {
    return { scrim: "animate-activity-in", marquee: "animate-activity-in" };
  }

  return drag
    ? {
        scrim: view.fullPage ? "animate-activity-scrim-full" : "animate-activity-scrim",
        marquee: "animate-activity-marquee",
      }
    : { scrim: "animate-activity-swap", marquee: "animate-activity-swap" };
}

/** A corner handle of the selection. */
function Handle({ className }: { className: string }) {
  return (
    <span
      className={cn("absolute size-2 rounded-xs bg-background ring-2 ring-primary", className)}
    />
  );
}

/** The crosshair at the selection's moving corner, centred on it. */
function Crosshair() {
  return (
    <span className="absolute -top-3 -left-3 size-6">
      <span className="absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 bg-white ring-1 ring-black/40" />
      <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white ring-1 ring-black/40" />
    </span>
  );
}

/**
 * The selection's size beside the crosshair, inside the selection. Its numbers count up with the
 * drag in CSS (registered integer properties shown through counters), so nothing re-renders.
 */
function PageSize({ size, fullPage }: { size: AgentPageSize | undefined; fullPage: boolean }) {
  const count = !fullPage && size;

  const counted: (CSSProperties & Record<`--activity-${"w" | "h"}`, number>) | undefined = count
    ? { "--activity-w": Math.round(count.width), "--activity-h": Math.round(count.height) }
    : undefined;

  return (
    <span
      data-slot="agent-activity-size"
      data-count={count ? "" : undefined}
      className={cn(
        "absolute right-3 bottom-3 rounded-md bg-primary px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-primary-foreground tabular-nums shadow-sm",
        count && "animate-activity-count",
      )}
      style={counted}
    >
      {fullPage ? "Full page" : null}
    </span>
  );
}

/**
 * The page as the shot found it, sliding in at the bottom left once the capture lands and out
 * again before the app drops it. Evidence carries a check.
 */
function Thumbnail({
  url,
  evidence,
  reduced,
}: {
  url: string;
  evidence: boolean;
  reduced: boolean;
}) {
  return (
    <div
      aria-hidden
      data-slot="agent-activity-thumbnail"
      className={cn(
        "absolute bottom-3 left-3 w-1/4 max-w-56 min-w-24 overflow-hidden rounded-lg bg-background shadow-lg ring-1 ring-border",
        reduced ? "animate-activity-thumbnail-fade" : "animate-activity-thumbnail",
      )}
    >
      <img src={url} alt="" draggable={false} className="block h-auto w-full" />
      {evidence && (
        <span className="absolute right-1.5 bottom-1.5 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm">
          <Icon icon={checkmarkFilled} className="size-3.5" />
        </span>
      )}
    </div>
  );
}

/**
 * Transitions, not keyframes: the bar creeps to 85% over the 1500 ms a page takes to settle, and
 * an end at any point retargets it to full before the bar fades.
 */
function LoadBar({ ended, reduced }: { ended: boolean; reduced: boolean }) {
  if (reduced) {
    return (
      <div
        data-slot="agent-activity-load"
        className={cn(
          "absolute inset-x-0 top-0 h-0.5",
          ended ? "animate-activity-out" : "animate-activity-in",
        )}
      >
        <div className="size-full origin-left scale-x-60 bg-primary opacity-60" />
      </div>
    );
  }

  return (
    <div
      data-slot="agent-activity-load"
      className={cn(
        "absolute inset-x-0 top-0 h-0.5 transition-opacity ease-fade",
        ended && "opacity-0 delay-150 duration-200",
      )}
    >
      <div
        className={cn(
          "size-full origin-left bg-primary transition-transform ease-out starting:scale-x-0",
          ended ? "scale-x-100 duration-150" : "scale-x-85 duration-1500",
        )}
      />
    </div>
  );
}

function Chip({
  chipKey,
  label,
  icon,
  late = false,
  reduced,
}: {
  chipKey: string;
  label: string;
  icon: CarbonIconDescriptor;
  late?: boolean;
  reduced: boolean;
}) {
  return (
    <div className="absolute inset-x-4 top-2 flex justify-center">
      <div
        data-slot="agent-activity-chip"
        data-chip={chipKey}
        className={cn(
          "flex h-7 max-w-full min-w-0 items-center rounded-full bg-background/90 px-2.5 text-xs text-foreground shadow-sm ring-1 ring-border",
          late ? "animate-activity-chip-in-late" : "animate-activity-chip-in",
        )}
      >
        {/* Keyed on the words, so a swap fades the new words in; the width snaps. */}
        <span
          key={label}
          className={cn("flex min-w-0 items-center gap-1.5", !reduced && "animate-activity-swap")}
        >
          <Icon icon={icon} className="size-3.5" />
          <span className="truncate">{label}</span>
        </span>
      </div>
    </div>
  );
}
