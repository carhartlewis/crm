import { cn } from "../../lib/utils";
import { type CSSProperties, useEffectEvent, useRef } from "react";
import { useMountEffect } from "../../hooks/use-mount-effect";
import { useSecondClock } from "./clock";
import { WORKFLOW_COPY } from "./copy";
import { RunIcon } from "./run-mark";
import { isLive, RUN_STATE } from "./run-state";
import { stepErrorText } from "./step-error";
import { StepTile } from "./step-tile";
import {
  formatQueue,
  formatSpan,
  headerText,
  layoutTimeline,
  placeBar,
  QUEUE_BAND_PX,
  QUEUE_BREAK_PX,
  queueSentence,
  spokenSeconds,
  type TimelineBar,
} from "./timeline";
import type { NodeRunState, WorkflowRunTimeline, WorkflowStepView } from "./types";

// The run as a waterfall for the logs dock (spec 8.6), ported from comp-neo's
// workflow-timeline.tsx without its motion library. One row per step and, on
// a shared axis that starts when the run started, a bar from the step's start
// to its end. A run that waited has a fixed-width queue band at the left, and
// the run's own axis restarts at 0s after it.
//
// React renders the layout once a second, from the shared clock. Between
// those renders, while the run is live, one requestAnimationFrame loop
// (`FrameLoop`, started in useMountEffect) writes each bar's place and its
// duration straight to the DOM through refs, so a running bar grows smoothly
// with no React render per frame. Ticks and grid lines glide with a CSS
// transition under 300ms. Under reduced motion the loop never starts and
// values jump each second.

/** The step column: narrower below 42rem of container, wider from 80rem. */
const NAME_COLUMN = "w-28 shrink-0 @2xl:w-48 @7xl:w-64";

const BAR_STYLE: Readonly<Record<NodeRunState, string>> = {
  not_run: "",
  queued: "",
  waiting_slot: "",
  // Waiting draws as a hatch (`WAIT_HATCH`): time that passes with no work.
  waiting: "border border-muted-foreground/30",
  running:
    "bg-foreground/15 after:absolute after:inset-y-0 after:right-0 after:w-0.5 after:bg-foreground",
  agent_working:
    "bg-foreground/15 after:absolute after:inset-y-0 after:right-0 after:w-0.5 after:bg-foreground",
  each_running:
    "bg-foreground/15 after:absolute after:inset-y-0 after:right-0 after:w-0.5 after:bg-foreground",
  succeeded: "bg-muted-foreground/45",
  skipped: "bg-muted-foreground/20",
  failed: "bg-foreground/80",
  outcome_unknown: "bg-foreground/80",
  canceled: "border border-dashed border-muted-foreground/70",
};

/** A 135° hatch of --muted-foreground at 12%: the queue band, with no tint. No utility draws stripes. */
const QUEUE_HATCH: CSSProperties = {
  backgroundImage:
    "repeating-linear-gradient(135deg, color-mix(in oklab, var(--muted-foreground) 12%, transparent) 0 4px, transparent 4px 8px)",
};

/** The waiting bar's hatch, a little stronger than the queue band's. */
const WAIT_HATCH: CSSProperties = {
  backgroundImage:
    "repeating-linear-gradient(135deg, color-mix(in oklab, var(--muted-foreground) 24%, transparent) 0 4px, transparent 4px 8px)",
};

function percent(value: number): string {
  return `${(value * 100).toFixed(3)}%`;
}

type BarStyle = {
  bar: { left: string; width: string };
  label: { left: string; right: string; marginLeft: string; marginRight: string };
  text: string;
  inside: boolean;
};

/** Where a bar and its duration sit for an axis of `axisMs` and a clock edge of `edgeMs`. */
function barStyle(bar: TimelineBar, axisMs: number, edgeMs: number): BarStyle {
  const end = bar.open ? Math.max(bar.startMs, edgeMs) : bar.startMs + bar.durationMs;
  const place = placeBar(bar.startMs, end, axisMs);

  return {
    bar: { left: percent(place.start), width: percent(place.width) },
    label: {
      left: place.label === "after" ? percent(place.start + place.width) : "auto",
      right:
        place.label === "before"
          ? percent(1 - place.start)
          : place.label === "inside"
            ? percent(1 - place.start - place.width)
            : "auto",
      marginLeft: place.label === "after" ? "8px" : "0px",
      marginRight: place.label === "inside" ? "10px" : place.label === "before" ? "8px" : "0px",
    },
    // A waiting bar says what it waits for: "Needs sign-in · 39m".
    text: bar.row.note
      ? `${bar.row.note} · ${formatSpan(end - bar.startMs)}`
      : formatSpan(end - bar.startMs),
    inside: place.label === "inside",
  };
}

function prefersReducedMotion(): boolean {
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

function rowLabel(bar: TimelineBar): string {
  const state = RUN_STATE[bar.row.state].word;

  if (bar.mark !== "bar" || isLive(bar.row.state))
    return WORKFLOW_COPY.timelineRowPending({ name: bar.row.name, state });

  const label = WORKFLOW_COPY.timelineRow({
    name: bar.row.name,
    state,
    start: spokenSeconds(bar.startMs),
    duration: spokenSeconds(bar.durationMs),
  });

  return bar.row.error ? `${label}. ${stepErrorText(bar.row.error)}` : label;
}

/**
 * One requestAnimationFrame loop while it is mounted. The timeline mounts it
 * only while the run is live, so a finished run has no loop. Under reduced
 * motion it never starts, and values change once a second.
 */
function FrameLoop({ onFrame }: { onFrame: () => void }) {
  // Read inside the loop: the newest callback, not the one at mount.
  const frame = useEffectEvent(onFrame);

  useMountEffect(() => {
    if (prefersReducedMotion()) return;

    let id = requestAnimationFrame(function loop() {
      frame();
      id = requestAnimationFrame(loop);
    });

    return () => cancelAnimationFrame(id);
  });

  return null;
}

/** The waterfall: an axis on top, then a row for each step. */
export function WorkflowTimeline({
  timeline,
  steps,
  selectedId,
  onSelect,
}: {
  timeline: WorkflowRunTimeline;
  /** The canvas's steps, for each row's tile. */
  steps: readonly WorkflowStepView[];
  selectedId?: string | null;
  /** A row was chosen: select its step on the canvas. */
  onSelect?: (id: string) => void;
}) {
  const now = useSecondClock(timeline.running);
  const layout = layoutTimeline(timeline, now);
  const byKey = new Map(steps.map((step) => [step.key, step]));
  const bars = useRef(new Map<string, HTMLSpanElement>());
  const labels = useRef(new Map<string, HTMLSpanElement>());

  // Each frame of a running run: the newest timeline, laid out at this moment.
  const frame = () => {
    const live = layoutTimeline(timeline, Date.now());

    for (const bar of live.bars) {
      if (bar.mark !== "bar") continue;

      const style = barStyle(bar, live.axisMs, live.edgeMs);
      const element = bars.current.get(bar.row.id);
      const label = labels.current.get(bar.row.id);
      const text = label?.firstChild;

      if (element) Object.assign(element.style, style.bar);

      if (label) Object.assign(label.style, style.label);

      // Change React's own text node, so the next render still owns it.
      if (text instanceof Text) text.nodeValue = style.text;
    }
  };

  const queue = layout.queue;
  const band = queue ? QUEUE_BAND_PX + QUEUE_BREAK_PX : 0;

  return (
    <div
      className="@container flex min-h-0 flex-1 flex-col overflow-y-auto border-t pb-2"
      data-slot="workflow-timeline"
    >
      {timeline.running ? <FrameLoop onFrame={frame} /> : null}
      <div className="sticky top-0 z-10 flex h-8 shrink-0 items-end gap-3 border-b bg-background px-4 pb-1 select-none">
        <span className={cn("truncate text-xs text-muted-foreground tabular-nums", NAME_COLUMN)}>
          {headerText(layout, {
            total: WORKFLOW_COPY.total,
            queued: WORKFLOW_COPY.queuedFor,
            totalQueued: WORKFLOW_COPY.totalQueued,
          })}
        </span>
        <span aria-hidden className="relative flex h-4 min-w-0 flex-1">
          {queue ? (
            <span
              className="flex shrink-0 items-end justify-center text-xs whitespace-nowrap text-muted-foreground tabular-nums"
              style={{ width: QUEUE_BAND_PX, marginRight: QUEUE_BREAK_PX }}
            >
              {queue.label}
            </span>
          ) : null}
          <span className="relative min-w-0 flex-1">
            {layout.ticks.map((tick) => (
              <span
                className="absolute bottom-0 text-xs whitespace-nowrap text-muted-foreground tabular-nums transition-all duration-200 ease-in-out motion-reduce:transition-none"
                key={tick.ms}
                style={{
                  left: percent(tick.at),
                  translate: tick.at < 0.06 ? "0" : tick.at > 0.94 ? "-100%" : "-50%",
                }}
              >
                {tick.label}
              </span>
            ))}
          </span>
        </span>
      </div>
      <div className="relative">
        <div aria-hidden className="pointer-events-none absolute inset-0 flex gap-3 px-4">
          <span className={NAME_COLUMN} />
          <span className="relative min-w-0 flex-1" style={{ marginLeft: band }}>
            {layout.ticks.map((tick) => (
              <span
                className="absolute inset-y-0 w-px bg-border/60 transition-all duration-200 ease-in-out motion-reduce:transition-none"
                key={tick.ms}
                style={{ left: percent(tick.at) }}
              />
            ))}
          </span>
        </div>
        <ul className="relative flex flex-col">
          {layout.bars.map((bar) => {
            const { row } = bar;
            const step = byKey.get(row.id);
            const style = bar.mark === "bar" ? barStyle(bar, layout.axisMs, layout.edgeMs) : null;
            const failed = row.state === "failed" || row.state === "outcome_unknown";

            return (
              <li data-status={row.state} key={row.id}>
                <button
                  aria-label={rowLabel(bar)}
                  aria-pressed={selectedId === row.id}
                  className="flex min-h-9 w-full items-center gap-3 rounded-md px-4 text-left outline-none transition-colors select-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-muted"
                  onClick={() => onSelect?.(row.id)}
                  type="button"
                >
                  <span className={cn("flex items-center gap-2", NAME_COLUMN)}>
                    {step ? (
                      <span className="hidden shrink-0 @2xl:flex">
                        <StepTile size="sm" step={step} />
                      </span>
                    ) : null}
                    <span className="min-w-0 flex-1 truncate text-label font-medium">
                      {row.name}
                    </span>
                    {failed ? <RunIcon state={row.state} /> : null}
                  </span>
                  <span className="flex h-9 min-w-0 flex-1">
                    {queue ? (
                      <span
                        className="relative shrink-0"
                        style={{
                          ...QUEUE_HATCH,
                          width: QUEUE_BAND_PX,
                          marginRight: QUEUE_BREAK_PX,
                        }}
                      >
                        {row.kind === "trigger" ? (
                          <span className="absolute top-1/2 right-1.5 -translate-y-1/2 text-xs text-muted-foreground tabular-nums">
                            {formatQueue(queue.ms)}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                    <span className="relative min-w-0 flex-1">
                      {row.kind === "trigger" && queue?.waiting ? (
                        <span className="absolute top-1/2 left-0 -translate-y-1/2 text-xs whitespace-nowrap text-muted-foreground">
                          {queue.reason
                            ? queueSentence(
                                { reason: queue.reason, ahead: queue.ahead },
                                {
                                  reason: WORKFLOW_COPY.queueReason,
                                  ahead: WORKFLOW_COPY.runsAhead,
                                },
                              )
                            : RUN_STATE.waiting_slot.word}
                        </span>
                      ) : null}
                      {bar.mark === "marker" && !queue?.waiting ? (
                        <>
                          <span className="absolute top-1/2 left-0 size-2.5 -translate-y-1/2 rounded-full bg-foreground" />
                          <span className="absolute top-1/2 left-4 -translate-y-1/2 text-xs text-muted-foreground">
                            {WORKFLOW_COPY.started}
                          </span>
                        </>
                      ) : null}
                      {bar.mark === "none" && !(row.kind === "trigger" && queue?.waiting) ? (
                        <span className="absolute top-1/2 left-0 -translate-y-1/2 text-xs text-muted-foreground">
                          {RUN_STATE[row.state].word}
                        </span>
                      ) : null}
                      {style ? (
                        <>
                          <span
                            className={cn(
                              "absolute top-1/2 h-4 min-w-1 -translate-y-1/2 rounded-sm",
                              BAR_STYLE[row.state],
                            )}
                            data-slot="workflow-timeline-bar"
                            data-status={row.state}
                            ref={(element) => {
                              if (element) bars.current.set(row.id, element);
                              else bars.current.delete(row.id);
                            }}
                            style={
                              row.state === "waiting" ? { ...WAIT_HATCH, ...style.bar } : style.bar
                            }
                          />
                          <span
                            className={cn(
                              "absolute top-1/2 -translate-y-1/2 text-xs whitespace-nowrap tabular-nums",
                              style.inside && failed ? "text-background" : "text-muted-foreground",
                            )}
                            ref={(element) => {
                              if (element) labels.current.set(row.id, element);
                              else labels.current.delete(row.id);
                            }}
                            style={style.label}
                          >
                            {style.text}
                          </span>
                        </>
                      ) : null}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
