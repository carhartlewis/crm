import type { WorkflowQueueReason, WorkflowRunTimeline, WorkflowTimelineRow } from "./types";

// Ported from comp-neo (packages/ui/src/patterns/workflow-editor/timeline.ts).
// The run waterfall's arithmetic, apart from any drawing: where each step's
// bar starts and how wide it is on a shared axis that begins when the run
// began, and which ticks the axis labels. A finished run's axis ends where the
// run ended. A running run's axis ends a little past "now", on a round number,
// so a bar grows toward the edge and the scale only jumps when it must.
// A run that was queued also has a queue band at the left of the axis. The
// band is a fixed width and not to scale: it holds how long the run waited,
// and the run's own axis restarts at 0s after it.

const HOUR_MS = 3_600_000;

const DAY_MS = 24 * HOUR_MS;

/**
 * The gaps the axis ticks may take, from 100ms to 30 days: a run that waits for a sign-in can
 * last days, and its axis must still hold at most `MAX_GAPS` labels.
 */
const TICK_STEPS_MS = [
  100,
  200,
  500,
  1000,
  2000,
  5000,
  10_000,
  15_000,
  30_000,
  60_000,
  120_000,
  300_000,
  600_000,
  900_000,
  1_800_000,
  HOUR_MS,
  2 * HOUR_MS,
  3 * HOUR_MS,
  6 * HOUR_MS,
  12 * HOUR_MS,
  DAY_MS,
  2 * DAY_MS,
  7 * DAY_MS,
  14 * DAY_MS,
  30 * DAY_MS,
];

/** The most gaps between two ticks the axis shows. */
const MAX_GAPS = 5;

/** The shortest axis, so a run of instant steps still has a scale. */
const MIN_AXIS_MS = 200;

/** How far past "now" a running run's axis reaches. */
const HEADROOM = 1.1;

/** A bar that ends this far along has no room for its duration after it. */
const LATE = 0.8;

/** A late bar this wide holds its duration inside its end; a narrower one puts it before its start. */
const WIDE = 0.25;

/** The queue band's width in px. It is the same for every wait: the band is not to scale. */
export const QUEUE_BAND_PX = 80;

/** The width in px of the break (`//`) between the band and the run's own axis. */
export const QUEUE_BREAK_PX = 12;

export type TimelineTick = {
  /** Milliseconds from the run's start. */
  ms: number;
  /** 0 to 1 along the axis. */
  at: number;
  label: string;
};

/** Where a run waited, or is waiting, before it started. */
export type TimelineQueue = {
  /** How long the run waited, or has waited so far. */
  ms: number;
  /** The run has not started: `ms` grows with the clock. */
  waiting: boolean;
  /** The band's header: `0–15s`. */
  label: string;
  /** Why it waits; only while `waiting`, and only when known. */
  reason: WorkflowQueueReason | null;
  /** Runs queued before this one; null when not known. */
  ahead: number | null;
};

export type TimelineMark =
  /** A bar from `start` for `width`, both 0 to 1 of the axis. */
  | "bar"
  /** The run's own start: a point at 0. */
  | "marker"
  /** A step that has not started, or never will: no bar, only its state in words. */
  | "none";

export type TimelineBar = {
  row: WorkflowTimelineRow;
  mark: TimelineMark;
  /** 0 to 1 of the axis. */
  start: number;
  /** 0 to 1 of the axis; the drawing gives a bar a minimum. */
  width: number;
  /** Milliseconds from the run's start to the step's start. */
  startMs: number;
  /** How long the step ran, or has run so far. */
  durationMs: number;
  /** The step is still going: its end is the run's clock. */
  open: boolean;
};

export type TimelineLayout = {
  /** How long the run has lasted, or lasted in all. */
  totalMs: number;
  /** Milliseconds from the run's start to the clock, or to its last moment; where a running step's bar ends. */
  edgeMs: number;
  axisMs: number;
  /** The gap between two ticks. */
  step: number;
  ticks: readonly TimelineTick[];
  bars: readonly TimelineBar[];
  /** Null when the run has no `queuedAt`: no band. */
  queue: TimelineQueue | null;
};

/** Where a bar and its duration sit on an axis of `axisMs`. */
export type BarPlace = {
  /** 0 to 1 of the axis. */
  start: number;
  /** 0 to 1 of the axis. */
  width: number;
  /** The duration goes after the bar, before its start (the bar is late and narrow), or inside its end. */
  label: "after" | "before" | "inside";
};

function parse(value: string | null): number | null {
  if (value === null) return null;

  const time = Date.parse(value);

  return Number.isNaN(time) ? null : time;
}

/** Two units, the second left out when it is 0: `2h`, `2h 5m`. */
const pair = (big: number, bigUnit: string, small: number, smallUnit: string) =>
  small === 0 ? `${big}${bigUnit}` : `${big}${bigUnit} ${small}${smallUnit}`;

/** `506ms`, `4.3s`, `1m 5s`, `2h 5m` or `1d 3h`: how long a step took. */
export function formatSpan(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;

  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;

  if (ms < HOUR_MS) {
    const seconds = Math.round(ms / 1000);

    return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }

  if (ms < DAY_MS) {
    const minutes = Math.floor(ms / 60_000);

    return pair(Math.floor(minutes / 60), "h", minutes % 60, "m");
  }

  const hours = Math.floor(ms / HOUR_MS);

  return pair(Math.floor(hours / 24), "d", hours % 24, "h");
}

/** An axis label: `0s`, `2s`, `0.5s`, `1m`, `1m 30s`, `6h`, `1d 12h`. */
export function formatTick(ms: number): string {
  if (ms === 0) return "0s";

  if (ms < 60_000) {
    const seconds = ms / 1000;

    return `${Number.isInteger(seconds) ? seconds : seconds.toFixed(1)}s`;
  }

  if (ms < HOUR_MS) {
    const minutes = Math.floor(ms / 60_000);

    return pair(minutes, "m", Math.round((ms % 60_000) / 1000), "s");
  }

  if (ms < DAY_MS) {
    const minutes = Math.round(ms / 60_000);

    return pair(Math.floor(minutes / 60), "h", minutes % 60, "m");
  }

  const hours = Math.round(ms / HOUR_MS);

  return pair(Math.floor(hours / 24), "d", hours % 24, "h");
}

/** The smallest tick gap that leaves at most `MAX_GAPS` gaps along `axisMs`. */
export function tickStep(axisMs: number): number {
  // Past the list, whole 30-day gaps: the axis never draws more than `MAX_GAPS` labels.
  return (
    TICK_STEPS_MS.find((step) => axisMs / step <= MAX_GAPS) ??
    Math.ceil(axisMs / MAX_GAPS / (30 * DAY_MS)) * 30 * DAY_MS
  );
}

/**
 * A queue time, to the second: `300ms`, `15s`, `2m 10s`, `1h 4m`. The band is
 * 80px wide, so it never writes tenths.
 */
export function formatQueue(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;

  const seconds = Math.round(ms / 1000);

  if (seconds < 60) return `${seconds}s`;

  if (seconds < 3600)
    return seconds % 60 === 0
      ? `${seconds / 60}m`
      : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;

  const minutes = Math.floor((seconds % 3600) / 60);

  return minutes === 0
    ? `${Math.floor(seconds / 3600)}h`
    : `${Math.floor(seconds / 3600)}h ${minutes}m`;
}

/** The queue band's header: the wait as a range from 0, such as `0–15s`. */
export function queueLabel(ms: number): string {
  return `0–${formatQueue(ms)}`;
}

/** The axis header's text: the wait while the run is queued, else the total with the wait. */
export function headerText(
  layout: TimelineLayout,
  words: {
    total: (time: string) => string;
    queued: (time: string) => string;
    totalQueued: (total: string, queued: string) => string;
  },
): string {
  const { queue } = layout;

  if (queue?.waiting) return words.queued(formatSpan(queue.ms));

  return queue
    ? words.totalQueued(formatSpan(layout.totalMs), formatQueue(queue.ms))
    : words.total(formatSpan(layout.totalMs));
}

/** The ticks of an axis of `axisMs` with `step` between them. */
export function axisTicks(axisMs: number, step: number): TimelineTick[] {
  const ticks: TimelineTick[] = [];

  for (let ms = 0; ms <= axisMs; ms += step)
    ticks.push({ ms, at: ms / axisMs, label: formatTick(ms) });

  return ticks;
}

/** Places a bar from `startMs` to `endMs` on an axis of `axisMs`. */
export function placeBar(startMs: number, endMs: number, axisMs: number): BarPlace {
  const start = Math.min(1, startMs / axisMs);
  const width = Math.min(1 - start, Math.max(0, endMs - startMs) / axisMs);
  const late = start + width > LATE;

  return {
    start,
    width,
    label: late && width > WIDE ? "inside" : late ? "before" : "after",
  };
}

/** Why a queued run waits, as one sentence part: `Workspace limit · 3 runs ahead`. */
export function queueSentence(
  queue: { reason: WorkflowQueueReason; ahead: number | null },
  words: {
    reason: Record<WorkflowQueueReason, string>;
    ahead: (runs: number) => string;
  },
): string {
  const reason = words.reason[queue.reason];

  return queue.ahead !== null && queue.ahead > 0
    ? `${reason} · ${words.ahead(queue.ahead)}`
    : reason;
}

/** The spoken form of a time, in seconds with one decimal: `4.3`. */
export function spokenSeconds(ms: number): string {
  return (Math.max(0, ms) / 1000).toFixed(1);
}

/** The newest moment any step or the run has reached. */
function latestMoment(timeline: WorkflowRunTimeline): number {
  let latest = parse(timeline.startedAt) ?? 0;

  for (const row of timeline.rows) {
    latest = Math.max(latest, parse(row.startedAt) ?? 0, parse(row.finishedAt) ?? 0);
  }

  return Math.max(latest, parse(timeline.finishedAt) ?? 0);
}

/** The trigger first, then steps by when they started; steps that have not started keep their own order after them. */
export function sortRows(rows: readonly WorkflowTimelineRow[]): WorkflowTimelineRow[] {
  const place = new Map(rows.map((row, index) => [row.id, index]));

  return rows.toSorted((a, b) => {
    if (a.kind !== b.kind) return a.kind === "trigger" ? -1 : 1;

    const left = parse(a.startedAt);
    const right = parse(b.startedAt);

    if (left !== null && right !== null && left !== right) return left - right;

    if (left !== null && right === null) return -1;

    if (left === null && right !== null) return 1;

    return (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0);
  });
}

function queueOf(timeline: WorkflowRunTimeline, now: number): TimelineQueue | null {
  const queuedAt = parse(timeline.queuedAt ?? null);

  if (queuedAt === null) return null;

  const started = parse(timeline.startedAt);
  const waiting = started === null && timeline.running;

  const end =
    started ?? (waiting ? Math.max(now, queuedAt) : (parse(timeline.finishedAt) ?? queuedAt));

  const ms = Math.max(0, end - queuedAt);

  return {
    ms,
    waiting,
    label: queueLabel(ms),
    reason: waiting ? (timeline.queue?.reason ?? null) : null,
    ahead: waiting ? (timeline.queue?.ahead ?? null) : null,
  };
}

/**
 * Lays a run out on its axis. `now` is the clock a running step grows to; a
 * run that is not running ignores it, so a finished run never changes.
 */
export function layoutTimeline(timeline: WorkflowRunTimeline, now: number): TimelineLayout {
  const first =
    parse(timeline.startedAt) ??
    timeline.rows.reduce<number | null>((earliest, row) => {
      const at = parse(row.startedAt);

      return at !== null && (earliest === null || at < earliest) ? at : earliest;
    }, null);

  const queue = queueOf(timeline, now);

  if (first === null)
    return {
      totalMs: 0,
      edgeMs: 0,
      axisMs: MIN_AXIS_MS,
      step: tickStep(MIN_AXIS_MS),
      ticks: [],
      queue,
      bars: sortRows(timeline.rows).map((row) => ({
        row,
        mark: "none",
        start: 0,
        width: 0,
        startMs: 0,
        durationMs: 0,
        open: false,
      })),
    };

  const known = latestMoment(timeline);
  const edge = timeline.running ? Math.max(now, known) : known;
  const elapsed = Math.max(edge - first, MIN_AXIS_MS);

  const step = tickStep(timeline.running ? elapsed * HEADROOM : elapsed);

  const axisMs = timeline.running ? Math.ceil((elapsed * HEADROOM) / step) * step : elapsed;

  const ticks = axisTicks(axisMs, step);

  const bars = sortRows(timeline.rows).map((row): TimelineBar => {
    const started = parse(row.startedAt);
    const finished = parse(row.finishedAt);

    if (row.kind === "trigger")
      return {
        row,
        mark: "marker",
        start: 0,
        width: 0,
        startMs: 0,
        durationMs: 0,
        open: false,
      };

    if (started === null)
      return {
        row,
        mark: "none",
        start: 0,
        width: 0,
        startMs: 0,
        durationMs: 0,
        open: false,
      };

    const startMs = Math.max(0, started - first);

    const growing =
      row.state === "running" ||
      row.state === "agent_working" ||
      row.state === "each_running" ||
      row.state === "queued" ||
      row.state === "waiting_slot";

    // A waiting step's last try has an end, but the step goes on until it resumes.
    const waits = row.state === "waiting" && timeline.running;

    // A step with no end of its own ends with the run, or is still going.
    const end = waits
      ? edge
      : (finished ??
        (growing && timeline.running ? edge : (parse(timeline.finishedAt) ?? started)));

    const durationMs = Math.max(0, end - started);

    // Only a step with no end of its own, or one that waits, in a run that goes on, follows the clock.
    const open = waits || (finished === null && growing && timeline.running);

    return {
      row,
      mark: "bar",
      start: Math.min(1, startMs / axisMs),
      width: Math.min(1 - Math.min(1, startMs / axisMs), durationMs / axisMs),
      startMs,
      durationMs,
      open,
    };
  });

  return {
    totalMs: elapsed,
    edgeMs: Math.max(0, edge - first),
    axisMs,
    step,
    ticks,
    bars,
    queue,
  };
}
