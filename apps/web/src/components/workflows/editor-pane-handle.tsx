import { useCallback } from "react";
import { haptic } from "../../lib/haptics.ts";
import {
  isClick,
  keyResize,
  nextCollapsed,
  type PaneId,
  type PaneSpec,
  type PaneZone,
  PANES,
  paneLimits,
  paneStore,
  rawPaneSize,
  resolvePaneSize,
  settledPaneSize,
  usePaneCollapsed,
  usePaneSize,
} from "./pane-resize.ts";

interface PaneDrag {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  /** The size when the press began (the collapsed size for collapsed logs). */
  readonly start: number;
  readonly startCollapsed: boolean;
  /** The editor or pane size, for the share limit. */
  readonly container: number | undefined;
  raw: number;
  zone: PaneZone;
  collapsed: boolean;
  moved: boolean;
}

/** At a limit, the cursor points the one way the edge can still go. */
const LIMIT_CURSORS: Readonly<Record<PaneId, string>> = {
  chat: "data-[limit=min]:cursor-e-resize data-[limit=max]:cursor-w-resize",
  detail: "data-[limit=min]:cursor-w-resize data-[limit=max]:cursor-e-resize",
  logs: "data-[limit=min]:cursor-n-resize data-[limit=max]:cursor-s-resize",
};

/** The element that holds the panes' CSS variables. */
const EDITOR = '[data-slot="workflow-editor"]';

/** The workflow pane: the logs' share is of its height. */
const WORKFLOW_PANE = '[data-slot="workflow-pane"]';

/**
 * One pane edge of the workflow editor (spec 8.2), on the sidebar rail model: drag to resize,
 * arrow keys resize, Escape cancels a drag, and a haptic ticks at each snap (the default, a
 * limit, collapse and reopen). Clicking the chat or logs edge toggles that pane.
 *
 * A drag writes the pane's CSS variable straight onto the editor, so React does not render while
 * the pointer moves. The release keeps the size in its cookie, which the editor reads.
 */
export function PaneHandle({ pane, label }: { pane: PaneId; label: string }) {
  const spec: PaneSpec = PANES[pane];
  const size = usePaneSize(pane);
  const collapsed = usePaneCollapsed(pane);
  const vertical = spec.axis === "x";

  const handleRef = useCallback(
    (handle: HTMLHRElement | null) => {
      const editor = handle?.closest<HTMLElement>(EDITOR);

      if (!handle || !editor) return;

      const edge: PaneSpec = PANES[pane];
      let drag: PaneDrag | null = null;

      const writeVar = (value: number) => editor.style.setProperty(edge.cssVar, `${value}px`);

      const containerSize = () => {
        if (pane === "chat") return editor.getBoundingClientRect().width;

        if (pane === "logs")
          return handle.closest<HTMLElement>(WORKFLOW_PANE)?.getBoundingClientRect().height;

        return undefined;
      };

      const isCollapsed = () => edge.collapsed !== undefined && paneStore.collapsed(pane);

      const finish = (commit: boolean) => {
        if (!drag) return;

        const current = drag;

        drag = null;
        delete handle.dataset["resizing"];
        delete handle.dataset["limit"];

        if (pane === "chat") delete editor.dataset["chatResizing"];

        if (handle.hasPointerCapture(current.pointerId))
          handle.releasePointerCapture(current.pointerId);

        if (!current.moved) return;

        if (!commit) {
          writeVar(current.startCollapsed ? current.start : paneStore.size(pane));

          return;
        }

        if (current.collapsed) {
          writeVar(edge.collapsed ?? current.start);
          paneStore.setCollapsed(pane, true);

          return;
        }

        const kept = settledPaneSize(
          current.raw,
          paneLimits(edge, current.container),
          edge.default,
        );

        writeVar(kept);
        paneStore.setSize(pane, kept);

        if (current.startCollapsed) paneStore.setCollapsed(pane, false);
      };

      const onPointerDown = (event: PointerEvent) => {
        if (event.button !== 0 || drag) return;

        event.preventDefault();
        handle.setPointerCapture(event.pointerId);

        const startCollapsed = isCollapsed();
        const container = containerSize();

        const start = startCollapsed
          ? (edge.collapsed ?? 0)
          : Math.min(paneStore.size(pane), paneLimits(edge, container).max);

        drag = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          start,
          startCollapsed,
          container,
          raw: start,
          zone: "free",
          collapsed: startCollapsed,
          moved: false,
        };
      };

      const onPointerMove = (event: PointerEvent) => {
        if (drag?.pointerId !== event.pointerId) return;

        const dx = event.clientX - drag.startX;
        const dy = event.clientY - drag.startY;

        if (!drag.moved) {
          if (isClick(dx, dy)) return;

          drag.moved = true;
          handle.dataset["resizing"] = "";

          if (pane === "chat") editor.dataset["chatResizing"] = "";
        }

        drag.raw = rawPaneSize(edge, drag.start, edge.axis === "x" ? dx : dy);

        const collapse = nextCollapsed(edge, drag.raw, drag.collapsed);

        if (collapse !== drag.collapsed) {
          drag.collapsed = collapse;
          haptic();
        }

        if (drag.collapsed) {
          writeVar(edge.collapsed ?? drag.start);

          return;
        }

        const { size: resolved, zone } = resolvePaneSize(
          drag.raw,
          paneLimits(edge, drag.container),
          edge.default,
        );

        if (zone !== drag.zone) {
          if (zone !== "free") haptic();

          drag.zone = zone;

          if (zone === "min" || zone === "max") handle.dataset["limit"] = zone;
          else delete handle.dataset["limit"];
        }

        writeVar(resolved);
      };

      const onPointerUp = (event: PointerEvent) => {
        if (drag?.pointerId !== event.pointerId) return;

        // A press that never moved is a click: toggle a collapsible pane.
        if (!drag.moved && edge.collapsed !== undefined)
          paneStore.setCollapsed(pane, !isCollapsed());

        finish(true);
      };

      const onPointerCancel = () => finish(false);

      const onWindowKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape" && drag?.moved) {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      };

      const onKeyDown = (event: KeyboardEvent) => {
        if (edge.collapsed !== undefined && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          paneStore.setCollapsed(pane, !isCollapsed());

          return;
        }

        const next = keyResize(
          edge,
          event.key,
          paneStore.size(pane),
          paneLimits(edge, containerSize()),
        );

        if (next === undefined) return;

        event.preventDefault();

        // Collapsed logs open at their kept height on any resize key.
        if (isCollapsed()) {
          if (pane !== "chat" || event.key === "ArrowRight") paneStore.setCollapsed(pane, false);

          return;
        }

        paneStore.setSize(pane, next);
      };

      handle.addEventListener("pointerdown", onPointerDown);
      handle.addEventListener("pointermove", onPointerMove);
      handle.addEventListener("pointerup", onPointerUp);
      handle.addEventListener("pointercancel", onPointerCancel);
      // The system took the pointer away (window blur, context menu): cancel, don't stick.
      handle.addEventListener("lostpointercapture", onPointerCancel);
      handle.addEventListener("keydown", onKeyDown);
      window.addEventListener("keydown", onWindowKeyDown, true);
      window.addEventListener("blur", onPointerCancel);

      return () => {
        finish(false);
        handle.removeEventListener("pointerdown", onPointerDown);
        handle.removeEventListener("pointermove", onPointerMove);
        handle.removeEventListener("pointerup", onPointerUp);
        handle.removeEventListener("pointercancel", onPointerCancel);
        handle.removeEventListener("lostpointercapture", onPointerCancel);
        handle.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keydown", onWindowKeyDown, true);
        window.removeEventListener("blur", onPointerCancel);
      };
    },
    [pane],
  );

  const shown = collapsed ? spec.collapsed : size;

  return (
    <hr
      ref={handleRef}
      aria-label={label}
      aria-orientation={vertical ? "vertical" : "horizontal"}
      aria-valuemin={spec.collapsed ?? spec.min}
      aria-valuemax={spec.max}
      aria-valuenow={shown}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- WAI-ARIA window splitter: a focusable separator that arrow keys resize.
      tabIndex={0}
      data-slot="workflow-pane-handle"
      data-pane={pane}
      className={[
        "relative z-10 m-0 shrink-0 border-0 bg-border outline-none select-none touch-none",
        "transition-colors hover:bg-foreground/20 focus-visible:bg-ring data-resizing:bg-foreground/30",
        "after:absolute",
        vertical
          ? "h-auto w-px cursor-col-resize after:inset-y-0 after:-inset-x-1.5"
          : "h-px w-full cursor-row-resize after:inset-x-0 after:-inset-y-1.5",
        LIMIT_CURSORS[pane],
      ].join(" ")}
    />
  );
}
