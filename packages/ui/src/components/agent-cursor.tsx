import cursor from "@carbon/icons/es/cursor--1/16.js";
import { carbonIcon } from "./icon";

const Pointer = carbonIcon(cursor);

/**
 * Where the agent is about to act in a browser pane, as in T3 Code: a pointer that slides to the
 * target (150 ms, the house ease-out), a ripple on a click, and a fade to low opacity once the
 * agent stops pointing. `x` and `y` are fractions of the page's width and height; the layer must
 * cover the page exactly. Each new `sequence` restarts the ripple and the fade. Under reduced
 * motion it appears at the target without sliding, and the ripple only fades.
 */
export function AgentCursor({
  x,
  y,
  phase,
  sequence,
}: {
  x: number;
  y: number;
  phase: "move" | "click";
  sequence: number;
}) {
  return (
    <div
      aria-hidden
      data-slot="agent-cursor-layer"
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
      style={{ containerType: "size" }}
    >
      <div
        data-slot="agent-cursor"
        className="absolute top-0 left-0 transition-transform duration-150 motion-reduce:transition-none"
        style={{
          transform: `translate3d(calc(${(x * 100).toFixed(3)} * 1cqw), calc(${(y * 100).toFixed(3)} * 1cqh), 0)`,
        }}
      >
        <div key={sequence} className="animate-cursor-rest">
          {phase === "click" && (
            <span className="absolute -top-2 -left-2 size-4 animate-cursor-ripple rounded-full bg-foreground/30" />
          )}
          <Pointer className="relative size-5 fill-foreground stroke-background drop-shadow-sm" />
        </div>
      </div>
    </div>
  );
}
