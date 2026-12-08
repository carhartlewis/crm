import { expect, test } from "bun:test";
import { browserActivity, type BrowserActivity, type ViewerInput } from "@comp/core/browser-stream";
import {
  HELD_KEYS_MAX,
  VIEW_HOLD_LIMIT_MS,
  activityCues,
  followsAgent,
  tabChange,
  viewHold,
  type ListedTab,
} from "./activity.ts";

/** A clock the test moves by hand. */
function clock(start = 1000) {
  let time = start;

  return { now: () => time, advance: (ms: number) => (time += ms) };
}

function cues(now = clock().now) {
  const sent: BrowserActivity[] = [];

  return { sent, cues: activityCues({ run: "abc123", send: (cue) => sent.push(cue), now }) };
}

const tab = (targetId: string, title = targetId, url = `https://${targetId}.example/`) =>
  ({ targetId, title, url, active: false }) satisfies ListedTab;

const key: ViewerInput = { type: "key", event: "down", key: "a", text: "a", modifiers: 0 };

const mouse: ViewerInput = {
  type: "mouse",
  event: "pressed",
  x: 10,
  y: 10,
  button: "left",
  clickCount: 1,
  modifiers: 0,
};

test("a cue's start and end share an id, the next cue's is higher, and both parse for the pane", () => {
  const { sent, cues: activity } = cues();

  const end = activity.begin({
    kind: "shot",
    tab: "T1",
    label: "Capturing evidence",
    evidence: true,
  });

  end("done");
  activity.begin({ kind: "scroll", tab: "T1", label: "Scrolling down", direction: "down" })("done");

  expect(sent.map(({ id, phase, outcome }) => ({ id, phase, outcome }))).toEqual([
    { id: 1, phase: "start", outcome: undefined },
    { id: 1, phase: "end", outcome: "done" },
    { id: 2, phase: "start", outcome: undefined },
    { id: 2, phase: "end", outcome: "done" },
  ]);
  expect(sent[0]).toMatchObject({ run: "abc123", kind: "shot", evidence: true, ttlMs: 60_000 });

  for (const cue of sent) expect(browserActivity.safeParse(cue).success).toBe(true);
});

test("a cue ends once, however often its end is called", () => {
  const { sent, cues: activity } = cues();

  const end = activity.begin({ kind: "wait", tab: "T1", label: "Waiting for the page" });
  end("failed");
  end("done");

  expect(sent.filter((cue) => cue.phase === "end")).toHaveLength(1);
  expect(sent.at(-1)?.outcome).toBe("failed");
});

test("words and tab ids too long for the pane are cut to fit", () => {
  const { sent, cues: activity } = cues();

  activity.begin({
    kind: "tab",
    tab: "T".repeat(300),
    from: "F".repeat(300),
    label: "x".repeat(400),
  });

  expect(browserActivity.safeParse(sent[0]).success).toBe(true);
  expect(sent[0]?.label).toHaveLength(160);
  expect(sent[0]?.from).toHaveLength(200);
});

test("a pane that attaches gets the running cue with what is left of its lifetime", () => {
  const time = clock();
  const { cues: activity } = cues(time.now);

  activity.begin({ kind: "navigate", tab: "T1", label: "Opening example.com" });
  time.advance(5000);

  expect(activity.current()).toMatchObject({ id: 1, phase: "start", ttlMs: 15_000 });
});

test("an ended cue isn't resent, and an older cue's end leaves the newer one running", () => {
  const { cues: activity } = cues();

  const first = activity.begin({ kind: "navigate", tab: "T1", label: "Going back" });
  const second = activity.begin({ kind: "shot", tab: "T1", label: "Taking a screenshot" });
  first("done");

  expect(activity.current()?.id).toBe(2);

  second("done");

  expect(activity.current()).toBeNull();
});

test("a cue that outlived its lifetime isn't resent", () => {
  const time = clock();
  const { cues: activity } = cues(time.now);

  activity.begin({ kind: "scroll", tab: "T1", label: "Scrolling down", direction: "down" });
  time.advance(1400);

  expect(activity.current()).toBeNull();
});

test("a held view drops the person's pointer and queues their keys until it moves again", () => {
  const hold = viewHold();

  expect(hold.input(mouse)).toBe(true);

  const release = hold.begin();

  expect(hold.held()).toBe(true);
  expect(hold.input(mouse)).toBe(false);
  expect(hold.input({ type: "wheel", x: 1, y: 1, deltaX: 0, deltaY: 100 })).toBe(false);
  expect(hold.input(key)).toBe(false);
  expect(hold.input({ type: "text", text: "hi" })).toBe(false);

  expect(release()).toEqual([key, { type: "text", text: "hi" }]);
  expect(hold.held()).toBe(false);
  expect(hold.input(mouse)).toBe(true);
});

test("a mouse button let go while the view is held is sent once it moves again", () => {
  const hold = viewHold();

  // The press reached the page before the shot began.
  expect(hold.input(mouse)).toBe(true);

  const release = hold.begin();
  const letGo: ViewerInput = { ...mouse, event: "released" };

  expect(hold.input({ ...mouse, event: "moved" })).toBe(false);
  expect(hold.input(letGo)).toBe(false);
  expect(release()).toEqual([letGo]);
});

test("holds nest: the view moves once the last lets go, and a release counts once", () => {
  const hold = viewHold();
  const outer = hold.begin();
  const inner = hold.begin();

  expect(inner()).toBeNull();
  expect(inner()).toBeNull();
  expect(hold.held()).toBe(true);
  expect(outer()).toEqual([]);
  expect(hold.held()).toBe(false);
});

test("the person can queue only so many keys while the view is held", () => {
  const hold = viewHold();
  const release = hold.begin();

  for (let index = 0; index < HELD_KEYS_MAX + 10; index++) hold.input(key);

  expect(release()).toHaveLength(HELD_KEYS_MAX);
});

test("a hold that lost its release goes stale and a reset lets the view go", () => {
  const time = clock();
  const hold = viewHold(time.now);
  const release = hold.begin();

  hold.input(key);
  time.advance(VIEW_HOLD_LIMIT_MS);

  expect(hold.stale()).toBe(false);

  time.advance(1);

  expect(hold.stale()).toBe(true);
  expect(hold.reset()).toEqual([key]);
  expect(hold.held()).toBe(false);
  // The lost release turning up later doesn't hold anything or give the keys again.
  expect(release()).toBeNull();
  expect(hold.held()).toBe(false);
  expect(hold.reset()).toBeNull();
});

test("a tab the last listing didn't have is a new tab", () => {
  const before = [tab("A")];
  const after = [tab("A"), tab("B")];

  expect(tabChange("A", "B", before, after)).toEqual({ op: "new", label: "Opening a new tab" });
});

test("leaving a tab that is gone is a close, named by its title", () => {
  const before = [tab("A", "Admin settings"), tab("B")];

  expect(tabChange("A", "B", before, [tab("B")])).toEqual({
    op: "close",
    label: "Closing Admin settings",
  });
  expect(tabChange("A", "B", undefined, [tab("B")])).toEqual({
    op: "close",
    label: "Closing the tab",
  });
});

test("moving between listed tabs is a switch, named by the tab's title or its site", () => {
  const tabs = [tab("A"), tab("B", "Users"), tab("C", "", "https://www.c.example/users")];

  expect(tabChange("A", "B", tabs, tabs)).toEqual({ op: "switch", label: "Switching to Users" });
  expect(tabChange("A", "C", tabs, tabs).label).toBe("Switching to c.example");
});

test("the view follows the agent when it followed, watched the old tab, or lost its own tab", () => {
  const tabs = [tab("A"), tab("B")];

  expect(followsAgent({ following: true, viewing: "B", previous: "A", tabs })).toBe(true);
  expect(followsAgent({ following: false, viewing: "A", previous: "A", tabs })).toBe(true);
  // The agent closed the tab the person was on.
  expect(followsAgent({ following: false, viewing: "C", previous: "A", tabs })).toBe(true);
  // The person is on a tab of their own.
  expect(followsAgent({ following: false, viewing: "B", previous: "A", tabs })).toBe(false);
});
