import cursor from "@carbon/icons/es/cursor--1/16.js";
import { useState } from "react";
import { cn } from "../lib/utils";
import { carbonIcon } from "./icon";

const Pointer = carbonIcon(cursor);

/**
 * The agent's pointer glyph, drawn to read on any page: a foreground fill with a background
 * outline and a soft shadow. Its tip sits about 3px inside the top-left corner of its box.
 */
export function AgentPointer({ className }: { className?: string }) {
  return (
    <Pointer
      className={cn("relative size-5 fill-foreground stroke-background drop-shadow-sm", className)}
    />
  );
}

/** Whether the pointer is gone, and how many times it has come back since it was first drawn. */
export interface CursorLife {
  readonly gone: boolean;
  readonly returns: number;
}

/**
 * The pointer's life after a render with `gone`. Each time it comes back from gone it counts a
 * return, and a new return draws a new pointer: it appears at its target instead of sliding there
 * from where the page moved under it.
 */
export function cursorLife(previous: CursorLife, gone: boolean): CursorLife {
  if (gone === previous.gone) return previous;

  return { gone, returns: previous.returns + (gone ? 0 : 1) };
}

/**
 * Where the agent is about to act in a browser pane, as in T3 Code: a pointer that slides to the
 * target (150 ms, the house ease-out), a ripple on a click, and a fade to low opacity once the
 * agent stops pointing. `x` and `y` are fractions of the page's width and height; the layer must
 * cover the page exactly. Each new `sequence` restarts the ripple and the fade. Under reduced
 * motion it appears at the target without sliding, and the ripple only fades. `gone` fades the
 * pointer out (150 ms) once the page has moved under it; it stays hidden until it is false again,
 * then fades in at its target (150 ms) without sliding from where it was.
 */
export function AgentCursor({
  x,
  y,
  phase,
  sequence,
  gone = false,
}: {
  x: number;
  y: number;
  phase: "move" | "click";
  sequence: number;
  gone?: boolean;
}) {
  const [life, setLife] = useState<CursorLife>({ gone, returns: 0 });
  const next = cursorLife(life, gone);

  if (next !== life) {
    setLife(next);
  }

  return (
    <div
      aria-hidden
      data-slot="agent-cursor-layer"
      className="pointer-events-none absolute inset-0 overflow-hidden select-none"
      style={{ containerType: "size" }}
    >
      <div
        // A pointer back from gone is a new element, so it has no old position to slide from.
        key={next.returns}
        data-slot="agent-cursor"
        data-gone={gone || undefined}
        className={cn(
          "absolute top-0 left-0 transition-transform duration-150 motion-reduce:transition-none",
          gone ? "animate-cursor-gone" : next.returns > 0 && "animate-cursor-back",
        )}
        style={{
          transform: `translate3d(calc(${(x * 100).toFixed(3)} * 1cqw), calc(${(y * 100).toFixed(3)} * 1cqh), 0)`,
        }}
      >
        <div key={sequence} className="animate-cursor-rest">
          {phase === "click" && (
            <span className="absolute -top-2 -left-2 size-4 animate-cursor-ripple rounded-full bg-foreground/30" />
          )}
          <AgentPointer />
        </div>
      </div>
    </div>
  );
}
