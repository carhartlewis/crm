import { useCallback, useId } from "react";
import {
  buildLines,
  DRAWING_HEIGHT,
  DRAWING_WIDTH,
  DROP_LIFE,
  drawLevels,
  drawLight,
  type Drop,
  excite,
  follow,
  LEVELS,
  settle,
  STILL,
  toDrawing,
  type Waves,
  type WatermarkLines,
} from "../lib/watermark-lines.ts";
import { COMP_MARK_PATH } from "./brand.tsx";

// The security background of the training certificate, behind sign-in and workspace setup. The
// lines are drawn in the text colour at a faint strength, so the backdrop follows light and dark.
// A small, faint light follows the pointer and brightens the lines under it, the mark's lines
// most, so the mark lights up only where the pointer is near it. Moving the pointer sends a ripple through the
// lines around it; a click starts a stronger ripple at its point. Frames write to the DOM
// directly, never through React state, and stop when nothing moves. Nothing moves under
// prefers-reduced-motion.

/** A line's strength on the paper, and at the mark's full strength. */
const PAPER = 0.07;
const MARK = 0.2;

/** The pointer's light: how much it adds to the paper's lines and to the mark's, and its radius. */
const PAPER_LIGHT = 0.08;
const MARK_LIGHT = 0.25;
const LIGHT_RADIUS = 140;

/** How much brighter the light gets while the pointer moves fast. */
const MOVING_LIGHT = 0.2;

/** The most click ripples running at once: a burst of clicks drops the oldest. */
const MOST_DROPS = 4;

/** A frame's longest step, so a tab that was hidden doesn't jump the waves' clock. */
const LONGEST_FRAME_MS = 64;

/** A click on one of these is meant for the control, not the background. */
const CONTROLS =
  "a, button, input, textarea, select, label, summary, [role='button'], [role='link'], [contenteditable='true']";

// Built once, when this lazy chunk loads.
const lines = buildLines(COMP_MARK_PATH);
const resting = drawLevels(lines);

const reduceMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Runs the light and the ripples on a drawn watermark until the returned function stops it. */
function animate(svg: SVGSVGElement, still: WatermarkLines, rest: string[]) {
  const paths = Array.from({ length: LEVELS + 1 }, (_, level) =>
    svg.querySelector<SVGPathElement>(`[data-level="${String(level)}"]`),
  );

  const paperLight = svg.querySelector<SVGPathElement>("[data-light='paper']");
  const markLight = svg.querySelector<SVGPathElement>("[data-light='mark']");
  const light = svg.querySelector<SVGRadialGradientElement>("radialGradient");
  // The last point the pointer was at, in drawing units. The ripple and the light stay there to
  // die away after the pointer leaves; `inside` says whether it is still over the backdrop.
  let at: [number, number] | undefined;
  let inside = false;
  let strength = 0;
  let presence = 0;
  let drops: (Drop & { start: number })[] = [];
  let time = 0;
  let last = 0;
  let frame = 0;
  let atRest = true;

  const draw = (levels: string[]) => {
    for (const [level, path] of paths.entries()) path?.setAttribute("d", levels[level] ?? "");
  };

  const shine = (amount: number) => {
    paperLight?.setAttribute("stroke-opacity", (PAPER_LIGHT * amount).toFixed(3));
    markLight?.setAttribute("stroke-opacity", (MARK_LIGHT * amount).toFixed(3));
  };

  const tick = (now: number) => {
    const elapsed = last ? Math.min(now - last, LONGEST_FRAME_MS) : 16;
    const here = inside ? 1 : 0;

    last = now;
    time += elapsed / 1000;
    strength = settle(strength, elapsed);
    presence = follow(presence, here, elapsed);
    drops = drops.filter((drop) => time - drop.start <= DROP_LIFE);

    const rippling = Boolean(at) && strength >= STILL;
    const moving = rippling || drops.length > 0;

    const waves: Waves | undefined = moving
      ? {
          wake: rippling && at ? { x: at[0], y: at[1], strength, time } : undefined,
          drops: drops.map((drop) => ({ ...drop, age: time - drop.start })),
        }
      : undefined;

    if (waves) draw(drawLevels(still, waves));
    else if (!atRest) draw(rest);

    atRest = !moving;

    if (at && presence > 0.002) {
      const [paper, mark] = drawLight(still, at, LIGHT_RADIUS, waves);

      light?.setAttribute("cx", at[0].toFixed(1));
      light?.setAttribute("cy", at[1].toFixed(1));
      paperLight?.setAttribute("d", paper);
      markLight?.setAttribute("d", mark);
    }

    shine(presence * (1 + MOVING_LIGHT * (rippling ? strength : 0)));

    if (moving || Math.abs(presence - here) > 0.002) {
      frame = requestAnimationFrame(tick);

      return;
    }

    // Nothing moves: stop, with nothing left over to start a ripple later.
    strength = 0;
    presence = here;
    frame = 0;
    last = 0;
  };

  const run = () => {
    if (!frame) frame = requestAnimationFrame(tick);
  };

  /** The event's point in drawing units, or nothing when it falls outside the backdrop. */
  const pointOf = (event: PointerEvent): [number, number] | undefined => {
    const box = svg.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;

    if (x < 0 || y < 0 || x > box.width || y > box.height) return undefined;

    return toDrawing(x, y, box.width, box.height);
  };

  // Only the primary pointer counts: a second finger would make the ripple and the light jump.
  const move = (event: PointerEvent) => {
    if (!event.isPrimary) return;

    const next = pointOf(event);

    if (!next) {
      inside = false;
      run();

      return;
    }

    if (at && inside) strength = excite(strength, Math.hypot(next[0] - at[0], next[1] - at[1]));

    at = next;
    inside = true;
    run();
  };

  const leave = (event: PointerEvent) => {
    if (!event.isPrimary) return;

    inside = false;
    run();
  };

  const click = (event: PointerEvent) => {
    if (!event.isPrimary || event.button !== 0) return;

    if (event.target instanceof Element && event.target.closest(CONTROLS)) return;

    const point = pointOf(event);

    if (!point) return;

    drops = [...drops.slice(1 - MOST_DROPS), { x: point[0], y: point[1], age: 0, start: time }];
    run();
  };

  globalThis.addEventListener("pointermove", move, { passive: true });
  globalThis.addEventListener("pointerdown", click, { passive: true });
  document.documentElement.addEventListener("pointerleave", leave);

  return () => {
    globalThis.removeEventListener("pointermove", move);
    globalThis.removeEventListener("pointerdown", click);
    document.documentElement.removeEventListener("pointerleave", leave);
    cancelAnimationFrame(frame);

    // Leave the drawing at rest, so a fresh attach (StrictMode, a remount) starts from it.
    if (!atRest) draw(rest);

    if (presence > 0) shine(0);
  };
}

/** The faint wave lines of the certificate, with the Comp AI mark raised in them. Fills its parent. */
export function CertificateWatermark({ className }: { className?: string }) {
  const lightId = `${useId()}-light`;

  const attach = useCallback((svg: SVGSVGElement | null) => {
    if (!svg || reduceMotion()) return;

    return animate(svg, lines, resting);
  }, []);

  return (
    <svg
      ref={attach}
      aria-hidden
      className={className}
      data-slot="certificate-watermark"
      fill="none"
      preserveAspectRatio="xMidYMid slice"
      stroke="currentColor"
      strokeLinejoin="round"
      strokeWidth={0.75}
      viewBox={`0 0 ${String(DRAWING_WIDTH)} ${String(DRAWING_HEIGHT)}`}
    >
      <defs>
        <radialGradient
          id={lightId}
          cx={DRAWING_WIDTH / 2}
          cy={DRAWING_HEIGHT / 2}
          r={LIGHT_RADIUS}
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="currentColor" />
          <stop offset="0.45" stopColor="currentColor" stopOpacity="0.5" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </radialGradient>
      </defs>
      {resting.map((d, level) => (
        <path
          d={d}
          data-level={level}
          key={`level-${String(level)}`}
          strokeOpacity={level === 0 ? PAPER : (MARK * level) / LEVELS}
          vectorEffect="non-scaling-stroke"
        />
      ))}
      <path
        data-light="paper"
        stroke={`url(#${lightId})`}
        strokeOpacity={0}
        vectorEffect="non-scaling-stroke"
      />
      <path
        data-light="mark"
        stroke={`url(#${lightId})`}
        strokeOpacity={0}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

export default CertificateWatermark;
