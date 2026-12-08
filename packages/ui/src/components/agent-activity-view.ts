// What the AgentActivity overlay draws over a browser pane (ADR 0065). The app reduces the
// worker's activity messages into this view; nothing here parses a message or keeps time.

/** What the agent is doing: a screenshot or capture, a navigation, a scroll, a tab change or a wait. */
export type AgentActivityKind = "shot" | "navigate" | "scroll" | "tab" | "wait";

/** One activity as the overlay draws it. */
export interface AgentActivityView {
  /** The activity's own key (`run:id`): a new key restarts its cue. */
  key: string;
  /** The chip's key: it stays the same while one chip swaps its words, so the chip doesn't re-enter. */
  chipKey: string;
  kind: AgentActivityKind;
  /** The chip's words, such as "Capturing evidence", or "Saved as evidence" once it ends. */
  label: string;
  /** Whether the chip shows: false for a scroll, which shows only its edge band. */
  chip: boolean;
  /** The step has finished, so its cue plays out and exits. */
  ended: boolean;
  /** How an ended step went: a done shot blinks its shutter, a failed one doesn't. */
  outcome?: "done" | "failed";
  /** A shot of the whole scroll height: its marquee is open at the bottom. */
  fullPage?: boolean;
  /** A shot saved as evidence: its selection always drags open. */
  evidence?: boolean;
  /** For a tab change, whether the agent opened, switched to or closed a tab. */
  op?: "new" | "switch" | "close";
  /** For a scroll, the way the page moves; its edge band shows where new content enters. */
  direction?: "up" | "down" | "left" | "right";
  /** Whether a shot's selection drags open with the crosshair riding its corner, or just fades in. */
  drag: boolean;
  /** The tab it plays on; for a tab change, the tab the agent moved to. */
  tab: string;
  /** For a tab change, the agent's previous tab. */
  from?: string;
  /** The chip enters after 400 ms, so a fast wait shows nothing: true for a wait. */
  delayChip?: boolean;
}

/**
 * A done shot's thumbnail. It outlives the shot's cue: the agent's next step can start, or move
 * the page, while it shows.
 */
export interface AgentThumbnail {
  /** The shot's activity key; the thumbnail shows the preview with the same key. */
  readonly key: string;
  /** The tab the shot was of. */
  readonly tab: string;
  /** A shot saved as evidence carries a check. */
  readonly evidence: boolean;
}

/** The page as a shot found it, for the thumbnail a done shot slides in. */
export interface AgentShotPreview {
  /** The shot's activity key: a preview shows only for its own shot. */
  readonly key: string;
  /** An image URL of the page (a blob or data URL). */
  readonly url: string;
}

/** The page's size in CSS pixels, which a shot's selection counts up to. */
export interface AgentPageSize {
  readonly width: number;
  readonly height: number;
}
