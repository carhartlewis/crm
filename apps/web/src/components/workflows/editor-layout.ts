import { useSyncExternalStore } from "react";

/**
 * The workflow editor's narrow points (spec 8.2, ADR 0039). They read the editor's own width, not
 * the viewport, because the sidebar takes part of the window.
 *
 * - From 64rem: the chat and the workflow side by side, with the detail docked beside the canvas.
 * - Below 64rem: Tabs (Chat / Workflow, `?pane=`), and the canvas stacks one step per row.
 * - Below 42rem: the detail opens as a bottom sheet.
 */

const REM = 16;

/** A chat and a canvas side by side need this much (ADR 0039). */
export const SPLIT_MIN = 64 * REM;

/** The app's one narrow point (AGENTS): below it the detail is a sheet. */
export const DOCK_MIN = 42 * REM;

export type EditorLayout = "split" | "tabs" | "narrow";

/** The layout for an editor `width` pixels wide. Before the first measure it is the split. */
export function editorLayout(width: number | null): EditorLayout {
  if (width === null || width >= SPLIT_MIN) return "split";

  return width >= DOCK_MIN ? "tabs" : "narrow";
}

/** What each layout shows. */
export function layoutParts(layout: EditorLayout) {
  return {
    /** Chat and workflow side by side; otherwise one at a time, in tabs. */
    split: layout === "split",
    /** The canvas puts one step per row. */
    stacked: layout !== "split",
    /** The detail docks beside the canvas; otherwise it is a bottom sheet. */
    dockDetail: layout !== "narrow",
  };
}

/** What the width store reads of its element. */
export interface Measurable {
  getBoundingClientRect(): { readonly width: number };
}

/** How the width store watches its element; tests pass their own. */
export type Observe<E extends Measurable> = (
  element: E,
  onWidth: (width: number) => void,
) => () => void;

const resizeObserve: Observe<HTMLElement> = (element, onWidth) => {
  let frame = 0;

  const observer = new ResizeObserver(([entry]) => {
    if (!entry) return;

    // A breakpoint change remounts panes and resizes the elements watched by the canvas.
    const width = entry.contentRect.width;

    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => onWidth(width));
  });

  observer.observe(element);

  return () => {
    observer.disconnect();
    cancelAnimationFrame(frame);
  };
};

/** The editor's width and layout, and the ref that measures them. */
export interface WidthStore<E extends Measurable> {
  readonly width: () => number | null;
  readonly layout: () => EditorLayout;
  /** Measures at once on commit, so the first paint already has the right layout. */
  readonly ref: (element: E | null) => (() => void) | undefined;
  readonly subscribe: (listener: () => void) => () => void;
}

/**
 * The editor's width, from an observer. `ref` goes on the editor's frame (a stable ref callback
 * with cleanup); components read the layout through `useEditorLayout`, which renders again only
 * when the layout changes, not on every pixel.
 */
export function createWidthStore<E extends Measurable>(observe: Observe<E>): WidthStore<E> {
  let width: number | null = null;
  const listeners = new Set<() => void>();

  const set = (next: number) => {
    const before = editorLayout(width);

    width = next;

    if (editorLayout(next) !== before) for (const listener of listeners) listener();
  };

  return {
    width: () => width,
    layout: () => editorLayout(width),

    ref(element) {
      if (!element) return undefined;

      set(element.getBoundingClientRect().width);

      return observe(element, set);
    },

    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The editor's width store in the browser, on a `ResizeObserver`. */
export const browserWidthStore = () => createWidthStore(resizeObserve);

/** The editor's layout, live. */
export function useEditorLayout(store: WidthStore<HTMLElement>): EditorLayout {
  return useSyncExternalStore(store.subscribe, store.layout, () => "split");
}
