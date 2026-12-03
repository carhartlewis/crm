import { type PointerEvent, useRef } from "react";

/** One day of a score: 0 to 100, or null on a day with nothing scored (a gap in the line). */
export interface ScoreHistoryPoint {
  /** `YYYY-MM-DD`, UTC. */
  readonly day: string;
  readonly percent: number | null;
  readonly met: number;
  readonly scored: number;
}

const dayLabel = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

const at = (day: string) => new Date(`${day}T00:00:00Z`).getTime();

/** Each point's place along the x axis, 0 to 100, by its date (missing days stay as gaps). */
export function pointPositions(points: readonly ScoreHistoryPoint[]) {
  const first = points[0];
  const last = points.at(-1);

  if (!first || !last) return [];

  const span = at(last.day) - at(first.day);

  return points.map((point) => (span === 0 ? 100 : ((at(point.day) - at(first.day)) / span) * 100));
}

/** The SVG path of the line, broken where a day has no score. Y is 100 at 0% and 0 at 100%. */
export function linePath(points: readonly ScoreHistoryPoint[], xs: readonly number[]) {
  let path = "";
  let drawing = false;

  points.forEach((point, index) => {
    if (point.percent === null) {
      drawing = false;

      return;
    }

    path += `${drawing ? "L" : "M"}${xs[index]?.toFixed(2)} ${(100 - point.percent).toFixed(2)}`;
    drawing = true;
  });

  return path;
}

/** The index of the point nearest an x position (0 to 100) that has a score. */
export function nearestPoint(
  points: readonly ScoreHistoryPoint[],
  xs: readonly number[],
  x: number,
) {
  let best = -1;

  points.forEach((point, index) => {
    if (point.percent === null) return;

    if (best === -1 || Math.abs((xs[index] ?? 0) - x) < Math.abs((xs[best] ?? 0) - x)) {
      best = index;
    }
  });

  return best;
}

/**
 * A framework's score over time (spec 4.9): one series, so no legend; the section title names it.
 * A 2px line in ink over a 10% wash on a fixed 0–100% axis with hairline gridlines, the last day
 * marked, and a crosshair with a readout that follows the pointer. The crosshair writes to the
 * DOM directly: hovering renders nothing. The figure's caption names it and a hidden table
 * carries every value, for screen readers and keyboards.
 */
export function ScoreHistory({
  points,
  label,
}: {
  points: readonly ScoreHistoryPoint[];
  /** What the chart shows, for its accessible name, such as "SOC 2 score, last 90 days". */
  label: string;
}) {
  const xs = pointPositions(points);
  const line = linePath(points, xs);
  const lastIndex = nearestPoint(points, xs, 100);
  const last = points[lastIndex];
  const firstDay = points[0]?.day;
  const lastDay = points.at(-1)?.day;

  // The area under each drawn run, closed to the baseline.
  const area = line
    .split("M")
    .filter(Boolean)
    .map((run) => {
      const coords = run.split("L");
      const start = coords[0]?.split(" ")[0];
      const end = coords.at(-1)?.split(" ")[0];

      return `M${start} 100L${run}L${end} 100Z`;
    })
    .join("");

  const plot = useRef<HTMLDivElement>(null);
  const crosshair = useRef<HTMLDivElement>(null);
  const marker = useRef<HTMLDivElement>(null);
  const readout = useRef<HTMLDivElement>(null);
  const value = useRef<HTMLSpanElement>(null);
  const detail = useRef<HTMLSpanElement>(null);
  const shown = useRef(-1);

  const show = (index: number) => {
    const point = points[index];

    if (!point || point.percent === null) return;

    shown.current = index;

    const x = `${xs[index] ?? 0}%`;
    const y = `${100 - point.percent}%`;

    for (const element of [crosshair.current, marker.current, readout.current]) {
      if (element) {
        element.style.left = x;
        element.hidden = false;
      }
    }

    if (marker.current) marker.current.style.top = y;

    if (readout.current) {
      // Keep the readout inside the plot near either edge.
      readout.current.style.translate = `${(xs[index] ?? 0) > 70 ? "-100%" : (xs[index] ?? 0) < 30 ? "0" : "-50%"} 0`;
    }

    if (value.current) value.current.textContent = `${point.percent}%`;

    if (detail.current) {
      detail.current.textContent = `${dayLabel.format(at(point.day))} · ${point.met} of ${point.scored} met`;
    }
  };

  const hide = () => {
    shown.current = -1;

    for (const element of [crosshair.current, marker.current, readout.current]) {
      if (element) element.hidden = true;
    }
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = plot.current?.getBoundingClientRect();

    if (!box || box.width === 0) return;

    show(nearestPoint(points, xs, ((event.clientX - box.left) / box.width) * 100));
  };

  return (
    <figure className="flex flex-col gap-1.5 select-none" data-slot="score-history">
      <div aria-hidden className="flex gap-2">
        <div className="flex h-32 shrink-0 flex-col justify-between text-right text-muted-foreground text-xs tabular-nums leading-none">
          <span className="-translate-y-1/2">100%</span>
          <span>50%</span>
          <span className="translate-y-1/2">0%</span>
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div
            className="relative h-32 text-foreground"
            onPointerLeave={hide}
            onPointerMove={onPointerMove}
            ref={plot}
          >
            <svg
              className="absolute inset-0 size-full overflow-visible"
              preserveAspectRatio="none"
              viewBox="0 0 100 100"
            >
              {[0, 50, 100].map((y) => (
                <line
                  className="stroke-border"
                  key={y}
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                  x1={0}
                  x2={100}
                  y1={y}
                  y2={y}
                />
              ))}
              <path d={area} fill="currentColor" fillOpacity={0.1} />
              <path
                d={line}
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            {last && last.percent !== null ? (
              <span
                aria-hidden
                className="absolute size-2 -translate-1/2 rounded-full bg-foreground ring-2 ring-background"
                style={{ left: `${xs[lastIndex]}%`, top: `${100 - last.percent}%` }}
              />
            ) : null}
            <div
              aria-hidden
              className="pointer-events-none absolute inset-y-0 w-px -translate-x-1/2 bg-muted-foreground/40"
              hidden
              ref={crosshair}
            />
            <div
              aria-hidden
              className="pointer-events-none absolute size-2.5 -translate-1/2 rounded-full bg-foreground ring-2 ring-background"
              hidden
              ref={marker}
            />
            <div
              aria-hidden
              className="pointer-events-none absolute -top-1 z-10 flex -translate-y-full flex-col whitespace-nowrap rounded-md border bg-popover px-2 py-1 text-popover-foreground shadow-sm"
              hidden
              ref={readout}
            >
              <span className="font-medium tabular-nums" ref={value} />
              <span className="text-muted-foreground text-xs tabular-nums" ref={detail} />
            </div>
          </div>
          <div className="flex justify-between pt-1 text-muted-foreground text-xs tabular-nums">
            <span>{firstDay ? dayLabel.format(at(firstDay)) : null}</span>
            <span>{lastDay && lastDay !== firstDay ? dayLabel.format(at(lastDay)) : null}</span>
          </div>
        </div>
      </div>
      <table className="sr-only">
        <caption>{label}</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Score</th>
            <th scope="col">Met</th>
          </tr>
        </thead>
        <tbody>
          {points.map((point) => (
            <tr key={point.day}>
              <td>{dayLabel.format(at(point.day))}</td>
              <td>{point.percent === null ? "No applicable requirements" : `${point.percent}%`}</td>
              <td>{`${point.met} of ${point.scored}`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
