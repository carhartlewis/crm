import { nextOpenState } from "@comp/ui/lib/sidebar-width";
import { rubberBand } from "@comp/ui/lib/rubber-band";
import { useSyncExternalStore } from "react";

/**
 * The workflow editor's three pane edges (spec 8.2): chat | workflow, canvas | detail and
 * canvas | logs. They use the sidebar rail model (`@comp/ui/lib/sidebar-width`): the size follows
 * the pointer between the limits, sticks at the default, and resists past a limit. The chat and logs
 * also collapse to a rail and header respectively when dragged past their minima, and open again when
 * dragged back. Sizes live in cookies, as `sidebar_width` does, and components read them with
 * `useSyncExternalStore`. This module is pure apart from the cookie store, which takes its
 * document as a dependency.
 */

export type PaneId = "chat" | "detail" | "logs";

export interface PaneSpec {
  /** The cookie that keeps the size. */
  readonly cookie: string;
  /** The CSS variable the editor sets, and that a drag writes. */
  readonly cssVar: string;
  readonly min: number;
  readonly max: number;
  readonly default: number;
  /** The most of its container the pane may take (the chat: half), or none. */
  readonly share?: number;
  /** Which way the pointer grows the pane: +1 right or down, -1 left or up. */
  readonly grow: 1 | -1;
  /** The pane's axis: the chat and the detail change width, the logs height. */
  readonly axis: "x" | "y";
  /** The collapsed size (chat rail or logs header), when the pane collapses. */
  readonly collapsed?: number;
}

export const PANES = {
  chat: {
    cookie: "workflow_chat_width",
    cssVar: "--workflow-chat-width",
    collapsed: 56,
    min: 320,
    max: 960,
    default: 448,
    share: 0.5,
    grow: 1,
    axis: "x",
  },
  detail: {
    cookie: "workflow_detail_width",
    cssVar: "--workflow-detail-width",
    min: 300,
    max: 520,
    default: 340,
    grow: -1,
    axis: "x",
  },
  logs: {
    cookie: "workflow_logs_height",
    cssVar: "--workflow-logs-height",
    min: 120,
    max: 640,
    default: 240,
    share: 0.7,
    grow: -1,
    axis: "y",
    collapsed: 44,
  },
} as const satisfies Record<PaneId, PaneSpec>;

/** The cookie that keeps whether the logs dock is collapsed. */
export const LOGS_COLLAPSED_COOKIE = "workflow_logs_collapsed";

/** A press that moves less than this is a click (spec 8.6: under 3px). */
export const CLICK_DISTANCE = 3;

/** One arrow key press changes a pane by this much. */
export const RESIZE_STEP = 16;

/** Drag the logs this far past their minimum and they collapse. */
export const COLLAPSE_DISTANCE = 48;

const REOPEN_HYSTERESIS = 16;
const SNAP_DISTANCE = 6;
const OVERDRAG = 48;

export interface PaneLimits {
  readonly min: number;
  readonly max: number;
}

/**
 * A pane's limits in a container of `container` pixels: the spec's limits, with the maximum cut
 * to the pane's share of the container. The minimum always wins.
 */
export function paneLimits(spec: PaneSpec, container?: number): PaneLimits {
  const shared =
    spec.share !== undefined && container !== undefined && container > 0
      ? Math.floor(container * spec.share)
      : spec.max;

  return { min: spec.min, max: Math.max(spec.min, Math.min(spec.max, shared)) };
}

export type PaneZone = "free" | "default" | "min" | "max";

export interface ResolvedSize {
  readonly size: number;
  readonly zone: PaneZone;
}

/**
 * Where a raw dragged size (start size + pointer travel) lands: inside the limits it follows the
 * pointer, within a few pixels of the default it sticks there, and past a limit it resists.
 */
export function resolvePaneSize(raw: number, limits: PaneLimits, fallback: number): ResolvedSize {
  if (raw < limits.min)
    return { size: limits.min + rubberBand(raw - limits.min, OVERDRAG), zone: "min" };

  if (raw > limits.max)
    return { size: limits.max + rubberBand(raw - limits.max, OVERDRAG), zone: "max" };

  if (fallback >= limits.min && fallback <= limits.max && Math.abs(raw - fallback) <= SNAP_DISTANCE)
    return { size: fallback, zone: "default" };

  return { size: raw, zone: "free" };
}

/** The size kept when a drag ends: clamped, or the default when it stuck there. */
export function settledPaneSize(raw: number, limits: PaneLimits, fallback: number): number {
  const { size, zone } = resolvePaneSize(raw, limits, fallback);

  if (zone === "min") return limits.min;

  if (zone === "max") return limits.max;

  return Math.round(size);
}

/** The raw size of a drag: the start size plus the pointer's travel in the pane's direction. */
export function rawPaneSize(spec: PaneSpec, start: number, travel: number): number {
  return start + travel * spec.grow;
}

/**
 * Whether a drag leaves the logs collapsed. Past the minimum by `COLLAPSE_DISTANCE` they collapse;
 * they open again only a little further back, so the edge does not flicker.
 */
export function nextCollapsed(spec: PaneSpec, raw: number, collapsed: boolean): boolean {
  if (spec === PANES.chat) return !nextOpenState(raw, !collapsed, spec.min);

  if (spec.collapsed === undefined) return false;

  const threshold = spec.min - COLLAPSE_DISTANCE;

  return collapsed ? raw <= threshold + REOPEN_HYSTERESIS : raw < threshold;
}

/** Whether a press is a click: it moved less than `CLICK_DISTANCE`. */
export function isClick(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) < CLICK_DISTANCE;
}

/**
 * An arrow key on a pane's edge: the keys of its axis grow or shrink it by `RESIZE_STEP`, in the
 * direction the edge moves. Undefined for any other key.
 */
export function keyResize(
  spec: PaneSpec,
  key: string,
  size: number,
  limits: PaneLimits,
): number | undefined {
  const keys = spec.axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  const index = keys.indexOf(key);

  if (index === -1) return undefined;

  // ArrowRight and ArrowDown move the edge right or down; the pane grows when that is its way.
  const travel = (index === 1 ? 1 : -1) * RESIZE_STEP;

  return Math.min(limits.max, Math.max(limits.min, size + travel * spec.grow));
}

/** A stored size, when it is a number inside the spec's limits. */
export function parsePaneSize(spec: PaneSpec, value: string | undefined): number | undefined {
  const size = Number(value);

  return value !== undefined && Number.isFinite(size) && size >= spec.min && size <= spec.max
    ? size
    : undefined;
}

// ---------------------------------------------------------------------------------------------
// The cookie store

/** What the store needs of `document`. */
export interface CookieJar {
  cookie: string;
}

const COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

function readCookie(jar: CookieJar, name: string) {
  return new RegExp(`(?:^|;\\s*)${name}=([^;]*)`).exec(jar.cookie)?.[1];
}

/** The pane sizes and collapsed states, kept in cookies. */
export function createPaneStore(jar: () => CookieJar | undefined) {
  const listeners = new Set<() => void>();

  const write = (name: string, value: string) => {
    const target = jar();

    if (!target) return;

    target.cookie = `${name}=${value}; path=/; max-age=${COOKIE_MAX_AGE}; samesite=lax`;

    for (const listener of listeners) listener();
  };

  return {
    /** The kept size, or the default. */
    size(pane: PaneId): number {
      const target = jar();
      const spec = PANES[pane];

      return (target && parsePaneSize(spec, readCookie(target, spec.cookie))) ?? spec.default;
    },

    setSize(pane: PaneId, size: number) {
      const spec = PANES[pane];

      write(spec.cookie, String(Math.round(Math.min(spec.max, Math.max(spec.min, size)))));
    },

    collapsed(pane: PaneId): boolean {
      const target = jar();

      return Boolean(target && readCookie(target, `workflow_${pane}_collapsed`) === "true");
    },

    setCollapsed(pane: PaneId, collapsed: boolean) {
      write(`workflow_${pane}_collapsed`, String(collapsed));
    },

    subscribe(listener: () => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type PaneStore = ReturnType<typeof createPaneStore>;

/** The app's store, on the page's cookies. */
export const paneStore = createPaneStore(() => globalThis.document);

/** A pane's kept size, live. */
export function usePaneSize(pane: PaneId, store: PaneStore = paneStore): number {
  return useSyncExternalStore(
    store.subscribe,
    () => store.size(pane),
    () => PANES[pane].default,
  );
}

/** Whether the pane is collapsed, live. */
export function usePaneCollapsed(pane: PaneId, store: PaneStore = paneStore): boolean {
  return useSyncExternalStore(
    store.subscribe,
    () => store.collapsed(pane),
    () => false,
  );
}

export function useChatPaneWidth() {
  const width = usePaneSize("chat");
  const collapsed = usePaneCollapsed("chat");

  return collapsed ? PANES.chat.collapsed : width;
}
