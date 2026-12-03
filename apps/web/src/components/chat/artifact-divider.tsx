import { useRef, type RefObject } from "react";

import {
  resolveSidebarWidth,
  settledWidth,
  nextOpenState,
  type WidthZone,
} from "@comp/ui/lib/sidebar-width";
import { haptic } from "../../lib/haptics.ts";

const limitsFor = (total: number) => ({ min: total / 4, max: total * 0.75, default: total / 2 });
const preference = "comp.artifact.chat-width";
const min = 25;
const max = 75;
const clamp = (n: number) => Math.min(max, Math.max(min, n));

export function savedChatWidth() {
  try {
    const value = Number(localStorage.getItem(preference));

    return Number.isFinite(value) && value >= min && value <= max ? value : 50;
  } catch {
    return 50;
  }
}

interface Drag {
  pointer: number;
  moved: boolean;
  open: boolean;
  wasOpen: boolean;
  zone: WidthZone;
  x: number;
  start: number;
  current: number;
  total: number;
}

export function ArtifactDivider({
  chat,
  width,
  save,
  expanded,
  onExpand,
  resizableOnly = false,
}: {
  chat: RefObject<HTMLDivElement | null>;
  width: number;
  save: (value: number) => void;
  expanded: boolean;
  resizableOnly?: boolean;
  onExpand: (value: boolean) => void;
}) {
  const drag = useRef<Drag | null>(null);

  function display(handle: HTMLHRElement, value: number) {
    chat.current?.style.setProperty("flex-basis", `${value}%`);
    handle.setAttribute("aria-valuenow", String(Math.round(value)));
    handle.setAttribute("aria-valuetext", `Artifact occupies ${Math.round(100 - value)} percent`);
  }

  function commit(handle: HTMLHRElement, value: number) {
    display(handle, value);
    save(value);

    try {
      localStorage.setItem(preference, String(value));
    } catch {
      /* The split still holds for this chat. */
    }
  }

  function finish(handle: HTMLHRElement, accept: boolean) {
    const move = drag.current;

    if (!move) return;
    drag.current = null;
    handle.parentElement?.removeAttribute("data-resizing-artifact");

    if (handle.hasPointerCapture(move.pointer)) handle.releasePointerCapture(move.pointer);

    chat.current?.removeAttribute("data-dragging");

    if (
      move.moved &&
      accept &&
      move.open &&
      Math.abs(settledWidth(move.current, limitsFor(move.total)) - move.current) > 0.5
    )
      chat.current?.setAttribute("data-settling", "");
    delete handle.dataset["limit"];

    if (!move.moved) {
      if (accept && !resizableOnly) onExpand(!expanded);

      return;
    }

    if (!accept) {
      onExpand(!move.wasOpen);
      display(handle, width);
    } else if (move.open)
      commit(handle, (100 * settledWidth(move.current, limitsFor(move.total))) / move.total);
    else display(handle, width);
  }

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- the WAI-ARIA window splitter takes both drag and arrow-key input.
    <hr
      aria-label="Resize artifact"
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(width)}
      aria-valuetext={`Artifact occupies ${Math.round(100 - width)} percent`}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- keyboard-operable window splitter.
      tabIndex={0}
      title={
        resizableOnly
          ? "Drag to resize"
          : expanded
            ? "Drag to resize · Click to show chat"
            : "Drag to resize · Click to expand"
      }
      className="absolute inset-y-0 left-0 z-20 m-0 hidden h-auto w-2 -translate-x-1/2 cursor-col-resize touch-none select-none border-0 outline-none before:absolute before:inset-y-3 before:left-1/2 before:w-px before:rounded-full before:transition-colors hover:before:bg-foreground/15 data-[limit=min]:cursor-e-resize data-[limit=max]:cursor-w-resize focus-visible:before:bg-ring @3xl/split:block"
      onPointerDown={(event) => {
        const pane = chat.current;
        const total = pane?.parentElement?.getBoundingClientRect().width;

        if (!pane || !total || !event.isPrimary || event.button !== 0) return;
        pane.removeAttribute("data-settling");
        const start = pane.getBoundingClientRect().width;
        drag.current = {
          pointer: event.pointerId,
          x: event.clientX,
          start,
          current: start,
          total,
          moved: false,
          zone: "free",
          open: !expanded,
          wasOpen: !expanded,
        };
        event.preventDefault();
        const handle = event.currentTarget;
        handle.focus({ preventScroll: true });
        handle.setPointerCapture(event.pointerId);
        handle.parentElement?.setAttribute("data-resizing-artifact", "");
      }}
      onPointerMove={(event) => {
        const move = drag.current;

        if (move?.pointer !== event.pointerId) return;
        const dx = event.clientX - move.x;

        if (!move.moved && Math.abs(dx) < 3) return;
        move.moved = true;
        chat.current?.setAttribute("data-dragging", "");
        move.current = move.start + dx;
        const limits = limitsFor(move.total);
        const open = resizableOnly || nextOpenState(move.current, move.open, limits.min);

        if (open !== move.open) {
          move.open = open;
          onExpand(!open);
          haptic();
        }

        if (!open) return;
        const resolved = resolveSidebarWidth(move.current, limits);

        if (resolved.zone !== move.zone) {
          if (resolved.zone !== "free") haptic();
          move.zone = resolved.zone;
          event.currentTarget.dataset["limit"] = resolved.zone;
        }

        display(event.currentTarget, (resolved.width * 100) / move.total);
      }}
      onPointerUp={(event) => {
        if (drag.current?.pointer === event.pointerId) finish(event.currentTarget, true);
      }}
      onLostPointerCapture={(event) => finish(event.currentTarget, false)}
      onPointerCancel={(event) => finish(event.currentTarget, false)}
      onBlur={(event) => finish(event.currentTarget, false)}
      onKeyDown={(event) => {
        if (event.key === "Escape" && drag.current) {
          event.stopPropagation();
          event.preventDefault();
          finish(event.currentTarget, false);

          return;
        }

        if (drag.current) return;

        if (!resizableOnly && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onExpand(!expanded);

          return;
        }

        if (expanded && event.key === "ArrowRight") {
          event.preventDefault();
          onExpand(false);

          return;
        }

        const total = chat.current?.parentElement?.clientWidth;

        if (!total || expanded) return;
        const step = ((event.shiftKey ? 64 : 16) * 100) / total;

        const change = new Map([
          ["ArrowLeft", width - step],
          ["ArrowRight", width + step],
          ["Home", min],
          ["End", max],
        ]);

        const next = change.get(event.key);

        if (next === undefined) return;
        event.preventDefault();
        commit(event.currentTarget, clamp(next));
      }}
    />
  );
}
