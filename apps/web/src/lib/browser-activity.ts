import {
  ACTIVITY_CONFIRM_MS,
  ACTIVITY_DRAG_GAP_MS,
  ACTIVITY_DRAG_MS,
  ACTIVITY_MERGE_MS,
  ACTIVITY_MIN_CHIP_MS,
  ACTIVITY_PAINT_FALLBACK_MS,
  ACTIVITY_SHOT_DONE_MS,
  ACTIVITY_THUMBNAIL_MS,
  ACTIVITY_WAIT_DELAY_MS,
  type BrowserActivity,
} from "@comp/core/browser-stream";
import { doneWords } from "@comp/core/browser-steps";
import type { AgentActivityView, AgentThumbnail } from "@comp/ui/components/agent-activity-view";

/** The pane's clock and timers, injected so tests control time. */
export interface ActivityClock {
  now(): number;
  /** Runs `run` after `ms`; the returned function cancels it. */
  setTimer(run: () => void, ms: number): () => void;
}

/**
 * How long an ended cue stays so its exit plays out before the overlay drops it: the load bar
 * finishes and fades (150 ms, then 200 ms after a 150 ms delay), and the follow veil lifts
 * (180 ms). A shot holds its done words instead, and a scroll's edge band runs on its own.
 */
const EXIT_MS: Record<BrowserActivity["kind"], number> = {
  shot: 0,
  navigate: 350,
  scroll: 0,
  tab: 180,
  wait: 0,
};

/** One cue the worker started, as the pane received it. */
interface Cue {
  readonly start: BrowserActivity;
  readonly startedAt: number;
  /** When its chip came on screen: a fresh wait's chip enters late, so a fast wait shows nothing. */
  readonly chipAt: number;
  readonly chipKey: string;
  readonly drag: boolean;
  /** The tab or its source was in the browser's tabs, so their leaving clears the cue. */
  seen: boolean;
  /** An end waiting for its moment: a shot's drag to finish, or a followed tab's paint. */
  pending?: BrowserActivity;
  ended: boolean;
}

const keyOf = (activity: BrowserActivity) => `${activity.run}:${activity.id}`;

/** Whether the cue's tab, or the tab it came from, is among `ids`. */
const within = (start: BrowserActivity, ids: ReadonlySet<string>) =>
  ids.has(start.tab) || (start.from !== undefined && ids.has(start.from));

function startView(cue: Cue): AgentActivityView {
  const { start } = cue;

  return {
    key: keyOf(start),
    chipKey: cue.chipKey,
    kind: start.kind,
    label: start.label,
    chip: start.kind !== "scroll",
    ended: false,
    fullPage: start.fullPage,
    evidence: start.evidence,
    op: start.op,
    direction: start.direction,
    drag: cue.drag,
    tab: start.tab,
    from: start.from,
    delayChip: cue.chipAt > cue.startedAt,
  };
}

/**
 * The pane's latest agent activity (ADR 0065), reduced from the worker's start and end messages
 * into what the overlay draws. Only the latest cue shows. Its timing lives here, not in the
 * overlay: a shot's done words wait for its drag, a followed tab's end waits for a frame of the
 * new tab, a chip stays long enough to read, and steps close together share one chip.
 */
export function createActivityTracker(clock: ActivityClock, changed: () => void) {
  let view: AgentActivityView | null = null;
  let cue: Cue | null = null;
  let lastRun: string | undefined;
  let lastId = -1;
  let lastShotEndAt = Number.NEGATIVE_INFINITY;
  /** When the last chip left the screen, and its key, so a start soon after keeps the chip. */
  let chipGoneAt = Number.NEGATIVE_INFINITY;
  let goneChipKey: string | undefined;
  /** The newest frame painted for each tab, on the worker's clock. */
  const paintedAt = new Map<string, number>();
  let tabs: ReadonlySet<string> | null = null;
  let cancel: (() => void) | undefined;
  /** The last done shot's thumbnail, with its own timers: the next step doesn't cut it short. */
  let thumbnail: AgentThumbnail | null = null;
  let cancelThumbnail: (() => void) | undefined;
  let thumbnailGeneration = 0;
  /** The shot whose thumbnail is coming or showing, so its image is kept until it has gone. */
  let thumbnailShot: string | undefined;

  function show(next: AgentActivityView | null) {
    view = next;
    changed();
  }

  /** The cue's one timer: its expiry while it runs, then its end or its clearing. */
  function schedule(run: () => void, ms: number) {
    cancel?.();

    let live = true;

    const stop = clock.setTimer(
      () => {
        if (!live) return;

        live = false;
        cancel = undefined;
        run();
      },
      Math.max(0, ms),
    );

    cancel = () => {
      live = false;
      stop();
    };
  }

  function unschedule() {
    cancel?.();
    cancel = undefined;
  }

  /** The cue leaves; if its chip was on screen, the next start may keep it. */
  function retire() {
    unschedule();

    if (cue && view?.chip && clock.now() >= cue.chipAt) {
      chipGoneAt = clock.now();
      goneChipKey = cue.chipKey;
    }

    cue = null;
  }

  function clear() {
    retire();

    if (view) show(null);
  }

  /**
   * A done shot slides its thumbnail in once its selection has dragged open, even when the next
   * step has already replaced its cue, and keeps it for ACTIVITY_THUMBNAIL_MS.
   */
  function slideThumbnail(next: AgentThumbnail, ms: number) {
    cancelThumbnail?.();

    // A newer thumbnail, or a reset, outdates this one's timers even if they still fire.
    const generation = ++thumbnailGeneration;

    thumbnailShot = next.key;

    cancelThumbnail = clock.setTimer(
      () => {
        if (generation !== thumbnailGeneration) return;

        thumbnail = next;
        changed();

        cancelThumbnail = clock.setTimer(() => {
          if (generation !== thumbnailGeneration) return;

          cancelThumbnail = undefined;
          thumbnailShot = undefined;
          thumbnail = null;
          changed();
        }, ACTIVITY_THUMBNAIL_MS);
      },
      Math.max(0, ms),
    );
  }

  function dropThumbnail() {
    thumbnailGeneration++;
    thumbnailShot = undefined;
    cancelThumbnail?.();
    cancelThumbnail = undefined;

    if (thumbnail) {
      thumbnail = null;
      changed();
    }
  }

  function begin(start: BrowserActivity) {
    if (start.run === lastRun && start.id <= lastId) return false;

    lastRun = start.run;
    lastId = start.id;
    retire();

    const now = clock.now();
    const kept = now - chipGoneAt <= ACTIVITY_MERGE_MS ? goneChipKey : undefined;
    const delayed = start.kind === "wait" && kept === undefined;

    cue = {
      start,
      startedAt: now,
      chipAt: delayed ? now + ACTIVITY_WAIT_DELAY_MS : now,
      chipKey: kept ?? keyOf(start),
      drag:
        start.kind === "shot" &&
        (start.evidence === true || now - lastShotEndAt > ACTIVITY_DRAG_GAP_MS),
      seen: tabs !== null && within(start, tabs),
      ended: false,
    };

    schedule(clear, start.ttlMs);
    show(startView(cue));

    return true;
  }

  function finish(end: BrowserActivity) {
    if (!cue || !view) return;

    const { start } = cue;
    const now = clock.now();
    const outcome = end.outcome ?? "done";
    const evidence = start.evidence ?? end.evidence ?? false;

    cue.ended = true;
    cue.pending = undefined;

    // A wait that ended before its chip came on screen showed nothing, so nothing lingers.
    if (now < cue.chipAt) {
      clear();

      return;
    }

    const hold =
      start.kind === "shot"
        ? outcome === "failed"
          ? ACTIVITY_CONFIRM_MS
          : ACTIVITY_SHOT_DONE_MS
        : EXIT_MS[start.kind];

    schedule(clear, Math.max(now + hold, cue.chipAt + ACTIVITY_MIN_CHIP_MS) - now);
    show({
      ...view,
      ended: true,
      outcome,
      label: doneWords(start.kind, evidence, outcome) ?? (end.label || start.label),
    });
  }

  function close(end: BrowserActivity) {
    if (!cue || cue.ended || cue.pending) return false;

    if (end.run !== cue.start.run || end.id !== cue.start.id) return false;

    const { start } = cue;
    const now = clock.now();

    if (start.kind === "shot") {
      lastShotEndAt = now;

      // The done words and the shutter wait until the marquee has dragged open.
      const dragged = cue.startedAt + ACTIVITY_DRAG_MS;

      if ((end.outcome ?? "done") === "done")
        slideThumbnail(
          { key: keyOf(start), tab: start.tab, evidence: start.evidence ?? end.evidence ?? false },
          cue.drag ? dragged - now : 0,
        );

      if (cue.drag && now < dragged) {
        cue.pending = end;
        schedule(() => finish(end), dragged - now);

        return true;
      }
    }

    // The veil lifts once the new tab is drawn, never over a stale or blank frame: any frame of
    // it captured since the cue started, since the worker's end can come after the tab's first
    // frames.
    if (
      start.kind === "tab" &&
      (start.follow ?? end.follow) &&
      (paintedAt.get(start.tab) ?? Number.NEGATIVE_INFINITY) < start.at
    ) {
      cue.pending = end;
      schedule(() => finish(end), ACTIVITY_PAINT_FALLBACK_MS);

      return true;
    }

    finish(end);

    return true;
  }

  return {
    snapshot: () => view,
    /** The last done shot's thumbnail while it shows; it outlives the shot's cue. */
    thumbnailSnapshot: () => thumbnail,
    /** The shot whose thumbnail is coming or showing: its image must stay until then. */
    thumbnailShot: () => thumbnailShot,
    /** Takes a worker message; true when it applies (a start newer than the last, or its end). */
    receive(activity: BrowserActivity) {
      return activity.phase === "start" ? begin(activity) : close(activity);
    },
    /** A frame of `tab` captured at `at` (the worker's clock) is on screen. */
    painted(tab: string, at: number) {
      paintedAt.set(tab, Math.max(paintedAt.get(tab) ?? Number.NEGATIVE_INFINITY, at));

      const end = cue?.pending;

      if (end && cue?.start.kind === "tab" && cue.start.tab === tab && at >= cue.start.at)
        finish(end);
    },
    /** The browser's tabs: a cue whose tab and source have both closed clears. */
    tabs(ids: readonly string[]) {
      const next = new Set(ids);

      tabs = next;

      for (const tab of paintedAt.keys()) if (!next.has(tab)) paintedAt.delete(tab);

      if (!cue) return;

      if (within(cue.start, next)) cue.seen = true;
      else if (cue.seen) clear();
    },
    /** Forgets everything: the pane closed, or a new socket opened and the worker resends. */
    reset() {
      unschedule();
      cue = null;
      lastRun = undefined;
      lastId = -1;
      lastShotEndAt = Number.NEGATIVE_INFINITY;
      chipGoneAt = Number.NEGATIVE_INFINITY;
      goneChipKey = undefined;
      paintedAt.clear();
      tabs = null;
      dropThumbnail();

      if (view) show(null);
    },
  };
}

export type ActivityTracker = ReturnType<typeof createActivityTracker>;
