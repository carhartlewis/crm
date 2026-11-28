/**
 * Marks the document with the input that last acted: `data-modality="keyboard"` or `"pointer"` on
 * the root. Overlays and the sidebar read it in globals.css and skip their motion when a key
 * opened or closed them: shortcuts are pressed many times a day, and motion makes them feel slow.
 */
export type Modality = "keyboard" | "pointer";

/** Where the mark goes: the document's root element, or a stand-in in tests. */
export type ModalityRoot = { dataset: Record<string, string | undefined> };

/** Held alone, these only change what a click does (⌘-click), so they do not count as keyboard. */
const MODIFIERS = new Set(["Alt", "Control", "Meta", "Shift", "CapsLock", "Fn"]);

export function modalityMarker(root: ModalityRoot) {
  // Written only on change: pointermove fires every frame, and each write restyles the page.
  const mark = (modality: Modality) => {
    if (root.dataset.modality !== modality) root.dataset.modality = modality;
  };

  return {
    keydown: (event: Pick<KeyboardEvent, "key">) => {
      if (!MODIFIERS.has(event.key)) mark("keyboard");
    },
    pointer: () => mark("pointer"),
  };
}

let installed = false;

/** Call once at startup. Capture phase, so the mark is set before any handler opens an overlay. */
export function trackInputModality() {
  if (installed || typeof document === "undefined") return;
  installed = true;

  const marker = modalityMarker(document.documentElement);
  const options = { capture: true, passive: true };

  window.addEventListener("keydown", marker.keydown, options);
  window.addEventListener("pointerdown", marker.pointer, options);
  window.addEventListener("pointermove", marker.pointer, options);
}
