// Runs inside the Eve sandbox beside the worker, so it imports only the worker's own files.
import { ACTIVITY_TTL_MS, type BrowserActivity, type ViewerInput } from "./stream.ts";

/** What the worker says when a cue starts; the run, id, clock and lifetime are filled in. */
export type ActivityStart = Omit<
  BrowserActivity,
  "run" | "id" | "phase" | "outcome" | "ttlMs" | "at"
>;

export type ActivityOutcome = NonNullable<BrowserActivity["outcome"]>;

/** Ends one cue. Only its first call sends anything. */
export type ActivityEnd = (outcome: ActivityOutcome) => void;

/**
 * The agent's activity as the pane shows it (ADR 0065). Each `begin` sends a start with the next
 * id and returns its end, which sends an end with the same id. Panes keep only the latest cue,
 * so the latest start is remembered for a pane that attaches while it runs.
 */
export function activityCues(options: {
  readonly run: string;
  readonly send: (activity: BrowserActivity) => void;
  readonly now?: () => number;
}) {
  const now = options.now ?? Date.now;
  let id = 0;
  let current: BrowserActivity | null = null;

  return {
    begin(fields: ActivityStart): ActivityEnd {
      id++;

      const start: BrowserActivity = {
        ...fields,
        tab: fields.tab.slice(0, 200),
        label: fields.label.slice(0, 160),
        run: options.run,
        id,
        phase: "start",
        ttlMs: ACTIVITY_TTL_MS[fields.kind],
        at: now(),
      };

      if (fields.from !== undefined) start.from = fields.from.slice(0, 200);

      current = start;
      options.send(start);

      let ended = false;

      return (outcome) => {
        if (ended) return;
        ended = true;

        if (current?.id === start.id) current = null;

        options.send({ ...start, phase: "end", outcome, at: now() });
      };
    },

    /**
     * The running cue for a pane that just attached, with what is left of its lifetime, or null
     * when none runs or it has outlived it.
     */
    current(): BrowserActivity | null {
      if (!current) return null;

      const left = current.ttlMs - (now() - current.at);

      if (left < 200) {
        current = null;

        return null;
      }

      return { ...current, ttlMs: Math.round(left) };
    },
  };
}

/** The longest the pane's view is held still before the worker lets it go anyway. */
export const VIEW_HOLD_LIMIT_MS = 30_000;

/** The most keys the person can type while the view is held; later ones are dropped. */
export const HELD_KEYS_MAX = 50;

/**
 * The pane's view held still while a shot changes the page's layout (ADR 0065). While held, the
 * person's pointer moves, presses and wheel input are dropped, since they would land on a layout
 * they can't see; their keys and button releases wait until the hold ends. Holds nest: the view moves again when the last ends.
 */
export function viewHold(now: () => number = Date.now) {
  let count = 0;
  let since = 0;
  // A forced release starts a new generation, so an older hold's release does nothing.
  let generation = 0;
  let keys: ViewerInput[] = [];

  const letGo = () => {
    const queued = keys;

    count = 0;
    keys = [];
    generation++;

    return queued;
  };

  return {
    held: () => count > 0,

    /**
     * Holds the view and returns its release, which gives back the keys to apply once the view
     * moves again, or null while another hold keeps it still. Only its first call counts.
     */
    begin(): () => ViewerInput[] | null {
      const mine = generation;
      let released = false;

      if (count === 0) since = now();
      count++;

      return () => {
        if (released || mine !== generation) return null;
        released = true;
        count--;

        return count > 0 ? null : letGo();
      };
    },

    /**
     * Whether the person's input goes to the page now; otherwise it was dropped or queued. A mouse
     * button let go during the hold is queued with the keys, so a press from before it never
     * stays down on the page.
     */
    input(input: ViewerInput) {
      if (count === 0) return true;

      const queues =
        input.type === "key" ||
        input.type === "text" ||
        (input.type === "mouse" && input.event === "released");

      if (queues && keys.length < HELD_KEYS_MAX) keys.push(input);

      return false;
    },

    /** The view was held for longer than any shot takes: a release was lost. */
    stale: () => count > 0 && now() - since > VIEW_HOLD_LIMIT_MS,

    /** Lets the view go whatever holds it, and gives back the queued keys; null if none held it. */
    reset: () => (count > 0 ? letGo() : null),
  };
}

/** A tab as agent-browser lists it. */
export interface ListedTab {
  readonly targetId: string;
  readonly title: string;
  readonly url: string;
  readonly active: boolean;
}

/**
 * agent-browser keeps a tab's title from when it last read it, so a tab that has navigated can
 * still say `about:blank` or its old address. Name such a tab by its site instead.
 */
export function tabTitle(tab: ListedTab) {
  if (tab.url === "about:blank") return "New tab";

  const title = tab.title.trim();

  if (title && title !== "about:blank" && !tab.url.includes(title)) return title;

  try {
    return new URL(tab.url).hostname.replace(/^www\./, "") || tab.url;
  } catch {
    return tab.url;
  }
}

/** A tab's name short enough for the chip's words. */
const chipName = (tab: ListedTab) => tabTitle(tab).slice(0, 140);

/** How the agent changed tabs, and the chip's words for it. */
export interface TabChange {
  readonly op: "new" | "switch" | "close";
  readonly label: string;
}

/**
 * How the agent moved from `previous` to `next`, from the tab listings before and after: it
 * opened a tab the last listing didn't have, closed the tab it was on, or switched.
 */
export function tabChange(
  previous: string,
  next: string,
  before: readonly ListedTab[] | undefined,
  after: readonly ListedTab[],
): TabChange {
  if (before && !before.some((tab) => tab.targetId === next))
    return { op: "new", label: "Opening a new tab" };

  if (!after.some((tab) => tab.targetId === previous)) {
    const closed = before?.find((tab) => tab.targetId === previous);

    return { op: "close", label: closed ? `Closing ${chipName(closed)}` : "Closing the tab" };
  }

  const shown = after.find((tab) => tab.targetId === next);

  return { op: "switch", label: shown ? `Switching to ${chipName(shown)}` : "Switching tabs" };
}

/**
 * Whether the person's view moves with the agent to its new tab: they were following it, they
 * were on the tab it left, or the agent closed the tab they were on.
 */
export function followsAgent(options: {
  readonly following: boolean;
  readonly viewing: string | undefined;
  readonly previous: string | undefined;
  readonly tabs: readonly ListedTab[];
}) {
  const { following, viewing, previous, tabs } = options;

  return (
    following ||
    viewing === previous ||
    viewing === undefined ||
    !tabs.some((tab) => tab.targetId === viewing)
  );
}
