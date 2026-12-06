import checkmarkOutline from "@carbon/icons/es/checkmark--outline/16.js";
import hourglass from "@carbon/icons/es/hourglass/16.js";
import skipForward from "@carbon/icons/es/skip--forward/16.js";
import subtractAlt from "@carbon/icons/es/subtract--alt/16.js";
import time from "@carbon/icons/es/time/16.js";
import warning from "@carbon/icons/es/warning/16.js";
import warningAlt from "@carbon/icons/es/warning--alt/16.js";
import type { CarbonIconDescriptor } from "../../components/icon";
import { formatSpan } from "./timeline";
import type { NodeRunState, StepRunView } from "./types";

// The one status vocabulary of the workflow editor (spec 8.1). State never
// shows through colour: each state has an icon shape (or a moving mark), a
// word, a text weight, and, for canceled, a faded card. Every state has a word,
// so no state depends on the icon alone.

/** A Carbon icon, the spinner, the agent's dot matrix, or no mark (keep an `h-5` spacer). */
export type RunMarkIcon = CarbonIconDescriptor | "spinner" | "dot-matrix" | null;

/** How the word reads. Each maps to one class list in `RUN_EMPHASIS`. */
export type RunEmphasis = "muted" | "foreground" | "strong" | "shimmer";

export type RunStateMeta = {
  icon: RunMarkIcon;
  /** The word alone, with no detail. */
  word: string;
  emphasis: RunEmphasis;
  /** The card shows at `opacity-50`. */
  faded: boolean;
};

export const RUN_STATE: Readonly<Record<NodeRunState, RunStateMeta>> = {
  not_run: { icon: null, word: "Not run", emphasis: "muted", faded: false },
  queued: { icon: time, word: "Queued", emphasis: "muted", faded: false },
  waiting_slot: { icon: time, word: "Waiting for a slot", emphasis: "muted", faded: false },
  waiting: { icon: hourglass, word: "Waiting", emphasis: "muted", faded: false },
  running: { icon: "spinner", word: "Running", emphasis: "foreground", faded: false },
  agent_working: { icon: "dot-matrix", word: "Working", emphasis: "shimmer", faded: false },
  each_running: { icon: "spinner", word: "Running", emphasis: "foreground", faded: false },
  succeeded: { icon: checkmarkOutline, word: "Succeeded", emphasis: "foreground", faded: false },
  skipped: { icon: skipForward, word: "Skipped", emphasis: "muted", faded: false },
  failed: { icon: warning, word: "Failed", emphasis: "strong", faded: false },
  outcome_unknown: {
    icon: warningAlt,
    word: "May have changed",
    emphasis: "foreground",
    faded: false,
  },
  canceled: { icon: subtractAlt, word: "Canceled", emphasis: "muted", faded: true },
};

/** Class names in full, so Tailwind sees them. */
export const RUN_EMPHASIS: Readonly<Record<RunEmphasis, string>> = {
  muted: "text-muted-foreground",
  foreground: "text-foreground",
  strong: "font-medium text-foreground",
  shimmer: "text-shimmer",
};

/** A step that works now: its edge in moves and its elapsed time ticks. */
export function isLive(state: NodeRunState): boolean {
  return state === "running" || state === "agent_working" || state === "each_running";
}

/** A state that ends nothing: the run can still change it. */
export function isPending(state: NodeRunState): boolean {
  return state === "queued" || state === "waiting_slot" || state === "waiting" || isLive(state);
}

/** An elapsed time that ticks: `12s`, `2m`, `1h 5m`. */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));

  if (seconds < 60) return `${seconds}s`;

  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) return `${minutes}m`;

  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;

  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`;
}

/** A time to come, in its largest unit: `2d`, `3h`, `5m`, `40s`. */
export function formatIn(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));

  if (seconds < 60) return `${seconds}s`;

  const minutes = Math.ceil(seconds / 60);

  if (minutes < 60) return `${minutes}m`;

  const hours = Math.ceil(minutes / 60);

  return hours < 24 ? `${hours}h` : `${Math.ceil(hours / 24)}d`;
}

/** What a word can add to its state. */
export type RunDetail = {
  queuePosition?: number;
  /** How long a live step has run so far. */
  elapsedMs?: number;
  /** How long a finished step took. */
  durationMs?: number;
  /** How long until a waiting step runs again. */
  resumesInMs?: number;
  /** What a waiting step waits for, in a word or two; it replaces "Resumes in". */
  waitingFor?: string;
  items?: { succeeded: number; failed: number; total: number };
};

/** The state's word with its detail: "Queued · #2", "Running · 12s", "120 of 480". */
export function runWord(state: NodeRunState, detail: RunDetail = {}): string {
  const { word } = RUN_STATE[state];

  switch (state) {
    case "queued":
      return detail.queuePosition ? `${word} · #${detail.queuePosition}` : word;
    case "waiting":
      if (detail.waitingFor) return detail.waitingFor;

      return detail.resumesInMs === undefined ? word : `Resumes in ${formatIn(detail.resumesInMs)}`;
    case "running":
    case "agent_working":
      return detail.elapsedMs === undefined ? word : `${word} · ${formatElapsed(detail.elapsedMs)}`;
    case "each_running":
      return detail.items
        ? `${detail.items.succeeded + detail.items.failed} of ${detail.items.total}`
        : word;
    case "succeeded":
      return detail.durationMs === undefined ? word : `${word} · ${formatSpan(detail.durationMs)}`;
    default:
      return word;
  }
}

function parse(value: string | null | undefined): number | null {
  if (!value) return null;

  const at = Date.parse(value);

  return Number.isNaN(at) ? null : at;
}

/** The detail of one step's run at `now`, for `runWord`. */
export function runDetail(run: StepRunView | undefined, now: number): RunDetail {
  if (!run) return {};

  const started = parse(run.startedAt);
  const finished = parse(run.finishedAt);
  const resumes = parse(run.resumesAt);

  return {
    queuePosition: run.queuePosition,
    elapsedMs: started !== null && isLive(run.state) && now > 0 ? now - started : undefined,
    durationMs: started !== null && finished !== null ? finished - started : undefined,
    resumesInMs: resumes !== null && now > 0 ? resumes - now : undefined,
    waitingFor: run.state === "waiting" ? run.waitingFor?.word : undefined,
    items: run.items,
  };
}
