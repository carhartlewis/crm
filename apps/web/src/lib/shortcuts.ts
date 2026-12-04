/**
 * Keyboard shortcuts, bound with react-hotkeys-hook (see components/shell/shortcuts.tsx). They
 * match on `event.code`, so they work on any layout and with Option held (on macOS, ⌥1 types
 * "¡"). `mod` is ⌘ on Apple platforms and Ctrl elsewhere.
 */
export interface Shortcut {
  readonly code: string;
  readonly mod?: boolean;
  readonly alt?: boolean;
  readonly shift?: boolean;
}

export const isApple = () => /Mac|iPhone|iPad/.test(navigator.userAgent);

// New chat: Overview, the workspace home, whose composer starts one (ADR 0018, spec 4.2). The
// Ask Comp AI button and the Overview tab both show it; it is bound once, with the tabs.
const newChat = { code: "Digit0", alt: true } as const;

export const shortcuts = {
  palette: { code: "KeyK", mod: true },
  sidebar: { code: "KeyB", mod: true },
  back: { code: "BracketLeft", mod: true },
  forward: { code: "BracketRight", mod: true },
  newChat,
  overview: newChat,
  // Create sheets, from any page (outside text fields): ⌥⇧ plus the kind's letter. ⌥ is the
  // app's own modifier (⌥0, ⌥1–⌥9), and browsers reserve no ⌥⇧ letters, unlike ⌘⇧C (inspect).
  newTask: { code: "KeyT", alt: true, shift: true },
  newPerson: { code: "KeyP", alt: true, shift: true },
  newPolicy: { code: "KeyO", alt: true, shift: true },
  newVendor: { code: "KeyV", alt: true, shift: true },
  newRisk: { code: "KeyR", alt: true, shift: true },
  // New workflow opens its composer page (`/workflows/new`), from any page.
  newWorkflow: { code: "KeyW", alt: true, shift: true },
  // The workflow canvas's camera (outside text fields). Never ⌘+ or ⌘−, which zoom the window.
  zoomIn: { code: "Equal" },
  zoomOut: { code: "Minus" },
  fitView: { code: "Digit1", shift: true },
} as const satisfies Record<string, Shortcut>;

/**
 * ⌥1 to ⌥9: the six tabs after Overview take `index` 0 to 5 (⌥1–⌥6), and the first three pinned
 * chats take 6 to 8 (⌥7–⌥9).
 */
export function pinnedShortcut(index: number): Shortcut | undefined {
  return index >= 0 && index < 9 ? { code: `Digit${index + 1}`, alt: true } : undefined;
}

/** The tab after Overview at `index` (⌥1–⌥6): `pinnedShortcut(index)`, never missing. */
export function tabShortcut(index: 0 | 1 | 2 | 3 | 4 | 5): Shortcut {
  return { code: `Digit${index + 1}`, alt: true };
}

/** The ⌥ number of the pinned chat at `index` (⌥7–⌥9 for the first three). */
export const PINNED_CHATS_FROM = 6;

export function pinnedChatShortcut(index: number): Shortcut | undefined {
  return pinnedShortcut(PINNED_CHATS_FROM + index);
}

/**
 * The shortcut in react-hotkeys-hook syntax ("mod+k", "alt+1", "mod+bracketleft"). The library
 * matches on `event.code` with "Key"/"Digit" stripped, so we spell the key the same way.
 */
export function toHotkey(shortcut: Shortcut) {
  return [
    ...(shortcut.mod ? ["mod"] : []),
    ...(shortcut.alt ? ["alt"] : []),
    ...(shortcut.shift ? ["shift"] : []),
    shortcut.code.toLowerCase().replace(/^(key|digit)/, ""),
  ].join("+");
}

const KEY_LABELS = new Map([
  ["BracketLeft", "["],
  ["BracketRight", "]"],
  ["Equal", "="],
  ["Minus", "-"],
]);

/** Key caps for display, e.g. ["⌘", "K"] on a Mac and ["Ctrl", "K"] elsewhere. */
export function shortcutKeys(shortcut: Shortcut, apple = isApple()) {
  const key = KEY_LABELS.get(shortcut.code) ?? shortcut.code.replace(/^(Key|Digit)/, "");

  return [
    ...(shortcut.mod ? [apple ? "⌘" : "Ctrl"] : []),
    ...(shortcut.alt ? [apple ? "⌥" : "Alt"] : []),
    ...(shortcut.shift ? [apple ? "⇧" : "Shift"] : []),
    key,
  ];
}

/** The shortcut as an `aria-keyshortcuts` value, e.g. "Meta+K" or "Alt+1". */
export function ariaKeyShortcuts(shortcut: Shortcut, apple = isApple()) {
  const key = KEY_LABELS.get(shortcut.code) ?? shortcut.code.replace(/^(Key|Digit)/, "");

  return [
    ...(shortcut.mod ? [apple ? "Meta" : "Control"] : []),
    ...(shortcut.alt ? ["Alt"] : []),
    ...(shortcut.shift ? ["Shift"] : []),
    key,
  ].join("+");
}
