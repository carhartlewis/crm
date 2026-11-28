/**
 * Keyboard focus across a remount. The editor remounts the canvas (a new `key`) when the step
 * detail opens or closes beside it, so the view fits again. The old frame leaves the DOM and the
 * browser drops focus to `<body>`, which would stop the canvas keys (j/k, Enter, Escape). The old
 * frame's ref cleanup notes that it held focus; the new frame's ref takes it in the same commit.
 */

interface Focusable<E> {
  contains(other: E | null): boolean;
  focus(options?: { preventScroll?: boolean }): void;
}

export interface FocusHandoffDeps<E> {
  /** The element that has focus now (`document.activeElement`). */
  readonly activeElement: () => E | null;
  /** Runs after the current commit (`queueMicrotask`), so a note never outlives it. */
  readonly defer: (run: () => void) => void;
}

/** A ref callback for a focusable frame that hands focus to the frame that replaces it. */
export function createFocusHandoff<E>(deps: FocusHandoffDeps<E>) {
  let pending = false;

  return (node: Focusable<E> | null) => {
    if (node === null) return;

    if (pending) {
      pending = false;
      node.focus({ preventScroll: true });
    }

    return () => {
      if (!node.contains(deps.activeElement())) return;

      pending = true;
      deps.defer(() => {
        pending = false;
      });
    };
  };
}

/** The browser's handoff, shared by every canvas frame (one canvas shows at a time). */
export const canvasFocusHandoff = createFocusHandoff<Element>({
  activeElement: () => (typeof document === "undefined" ? null : document.activeElement),
  defer: (run) => queueMicrotask(run),
});
