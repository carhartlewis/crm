import { describe, expect, test } from "bun:test";
import { ACTIVITY_TTL_MS, type BrowserActivity } from "@comp/core/browser-stream";
import type { AgentActivityView } from "@comp/ui/components/agent-activity-view";
import { createActivityTracker } from "./browser-activity.ts";

/** A clock the test moves by hand, firing timers as their time comes. */
function setup() {
  let now = 0;
  let timers: { at: number; run: () => void; live: boolean }[] = [];
  const views: (AgentActivityView | null)[] = [];

  const tracker = createActivityTracker(
    {
      now: () => now,
      setTimer(run, ms) {
        const timer = { at: now + ms, run, live: true };
        timers.push(timer);

        return () => {
          timer.live = false;
        };
      },
    },
    () => views.push(tracker.snapshot()),
  );

  function advance(ms: number) {
    const until = now + ms;

    for (;;) {
      const due = timers
        .filter((timer) => timer.live && timer.at <= until)
        .toSorted((a, b) => a.at - b.at)[0];

      if (!due) break;

      now = due.at;
      due.live = false;
      due.run();
    }

    timers = timers.filter((timer) => timer.live);
    now = until;
  }

  return { tracker, views, advance };
}

const start = (id: number, fields: Partial<BrowserActivity> = {}): BrowserActivity => ({
  run: "r1",
  id,
  phase: "start",
  kind: "navigate",
  tab: "T1",
  label: "Opening example.com",
  ttlMs: ACTIVITY_TTL_MS.navigate,
  at: 1000,
  ...fields,
});

const end = (
  activity: BrowserActivity,
  fields: Partial<BrowserActivity> = {},
): BrowserActivity => ({
  ...activity,
  phase: "end",
  outcome: "done",
  ...fields,
});

const shot = (id: number, fields: Partial<BrowserActivity> = {}) =>
  start(id, {
    kind: "shot",
    label: "Taking a screenshot",
    ttlMs: ACTIVITY_TTL_MS.shot,
    ...fields,
  });

const follow = (id: number) =>
  start(id, {
    kind: "tab",
    op: "new",
    tab: "T2",
    from: "T1",
    follow: true,
    label: "Opening a new tab",
    ttlMs: ACTIVITY_TTL_MS.tab,
    at: 2000,
  });

describe("ordering", () => {
  test("a start with a higher id replaces the current activity", () => {
    const { tracker } = setup();

    expect(tracker.receive(start(1))).toBe(true);
    expect(tracker.receive(start(2, { kind: "wait", label: "Waiting for the page" }))).toBe(true);
    expect(tracker.snapshot()).toMatchObject({ key: "r1:2", kind: "wait", ended: false });
  });

  test("a lower id from the same run is ignored, and a lower id from a new run is accepted", () => {
    const { tracker } = setup();

    tracker.receive(start(5));
    expect(tracker.receive(start(4))).toBe(false);
    expect(tracker.receive(start(5))).toBe(false);
    expect(tracker.snapshot()?.key).toBe("r1:5");

    // The worker restarted, so its ids start again.
    expect(tracker.receive(start(1, { run: "r2" }))).toBe(true);
    expect(tracker.snapshot()?.key).toBe("r2:1");
  });

  test("an end with a mismatched id or run is ignored", () => {
    const { tracker } = setup();
    const opening = start(3);

    tracker.receive(opening);
    expect(tracker.receive(end(opening, { id: 2 }))).toBe(false);
    expect(tracker.receive(end(opening, { run: "r9" }))).toBe(false);
    expect(tracker.snapshot()?.ended).toBe(false);

    expect(tracker.receive(end(opening))).toBe(true);
    expect(tracker.snapshot()?.ended).toBe(true);
  });
});

describe("shots", () => {
  test("an end 50 ms after the start applies once the 720 ms drag finishes, holds 1800 ms, then clears", () => {
    const { tracker, advance } = setup();
    const taking = shot(1);

    tracker.receive(taking);
    expect(tracker.snapshot()).toMatchObject({
      drag: true,
      chip: true,
      label: "Taking a screenshot",
    });

    advance(50);
    tracker.receive(end(taking));
    expect(tracker.snapshot()?.ended).toBe(false);

    advance(669);
    expect(tracker.snapshot()?.ended).toBe(false);
    advance(1);
    expect(tracker.snapshot()).toMatchObject({
      ended: true,
      outcome: "done",
      label: "Screenshot taken",
    });

    advance(1799);
    expect(tracker.snapshot()).not.toBeNull();
    advance(1);
    expect(tracker.snapshot()).toBeNull();
  });

  test("evidence holds its thumbnail and done words for 1800 ms", () => {
    const { tracker, advance } = setup();
    const capturing = shot(1, { evidence: true, fullPage: true, label: "Capturing evidence" });

    tracker.receive(capturing);
    advance(800);
    tracker.receive(end(capturing));
    expect(tracker.snapshot()).toMatchObject({
      ended: true,
      evidence: true,
      fullPage: true,
      label: "Saved as evidence",
    });

    advance(1799);
    expect(tracker.snapshot()).not.toBeNull();
    advance(1);
    expect(tracker.snapshot()).toBeNull();
  });

  test("a failed shot says so for 1200 ms, with no done outcome for the shutter", () => {
    const { tracker, advance } = setup();
    const taking = shot(1);

    tracker.receive(taking);
    advance(800);
    tracker.receive(end(taking, { outcome: "failed" }));
    expect(tracker.snapshot()).toMatchObject({
      ended: true,
      outcome: "failed",
      label: "Could not take the screenshot",
    });

    advance(1200);
    expect(tracker.snapshot()).toBeNull();
  });

  test("a screenshot within 3 s of the last shot skips the drag; evidence always drags", () => {
    const { tracker, advance } = setup();
    const first = shot(1);

    tracker.receive(first);
    advance(300);
    tracker.receive(end(first));
    advance(2000);

    const second = shot(2);
    tracker.receive(second);
    expect(tracker.snapshot()?.drag).toBe(false);

    // Without a drag, the end applies at once.
    tracker.receive(end(second));
    expect(tracker.snapshot()?.ended).toBe(true);

    tracker.receive(shot(3, { evidence: true }));
    expect(tracker.snapshot()?.drag).toBe(true);

    advance(3001);
    tracker.receive(shot(4));
    expect(tracker.snapshot()?.drag).toBe(true);
  });
});

describe("timing", () => {
  test("a start with no end clears ttlMs after it was received", () => {
    const { tracker, advance } = setup();

    tracker.receive(
      start(1, { kind: "scroll", direction: "down", label: "Scrolling down", ttlMs: 1500 }),
    );
    expect(tracker.snapshot()).toMatchObject({ chip: false, direction: "down" });

    advance(1499);
    expect(tracker.snapshot()).not.toBeNull();
    advance(1);
    expect(tracker.snapshot()).toBeNull();
  });

  test("a chip stays at least 600 ms, even when its step ends at once", () => {
    const { tracker, advance } = setup();
    const waiting = start(1, { kind: "tab", op: "switch", label: "Switching to Docs" });

    tracker.receive(waiting);
    advance(100);
    tracker.receive(end(waiting));
    expect(tracker.snapshot()?.ended).toBe(true);

    advance(499);
    expect(tracker.snapshot()).not.toBeNull();
    advance(1);
    expect(tracker.snapshot()).toBeNull();
  });

  test("an end followed within 300 ms by a start keeps the chip and swaps its words", () => {
    const { tracker, advance } = setup();
    const opening = start(1);

    tracker.receive(opening);
    advance(1000);
    tracker.receive(end(opening));
    // The load bar's exit plays out, then the chip leaves.
    advance(350);
    expect(tracker.snapshot()).toBeNull();

    advance(250);
    tracker.receive(start(2, { kind: "shot", label: "Taking a screenshot" }));
    expect(tracker.snapshot()).toMatchObject({
      key: "r1:2",
      chipKey: "r1:1",
      label: "Taking a screenshot",
    });
  });

  test("a start long after the last chip left gets a chip of its own", () => {
    const { tracker, advance } = setup();
    const opening = start(1);

    tracker.receive(opening);
    advance(1000);
    tracker.receive(end(opening));
    advance(350 + 301);

    tracker.receive(start(2, { kind: "shot" }));
    expect(tracker.snapshot()?.chipKey).toBe("r1:2");
  });

  test("a fast wait shows nothing and leaves at once; a slow one keeps its chip 600 ms", () => {
    const { tracker, advance } = setup();
    const fast = start(1, { kind: "wait", label: "Waiting for the page" });

    tracker.receive(fast);
    expect(tracker.snapshot()).toMatchObject({ delayChip: true });
    advance(300);
    tracker.receive(end(fast));
    expect(tracker.snapshot()).toBeNull();

    advance(5000);

    const slow = start(2, { kind: "wait", label: "Waiting for the page" });
    tracker.receive(slow);
    advance(500);
    tracker.receive(end(slow));
    expect(tracker.snapshot()?.ended).toBe(true);

    // The chip came on screen at 400 ms, so it stays until 1000 ms.
    advance(499);
    expect(tracker.snapshot()).not.toBeNull();
    advance(1);
    expect(tracker.snapshot()).toBeNull();
  });

  test("a wait that follows a chip on screen takes it over without a delay", () => {
    const { tracker } = setup();

    tracker.receive(start(1));
    tracker.receive(start(2, { kind: "wait", label: "Waiting for the page" }));
    expect(tracker.snapshot()).toMatchObject({ chipKey: "r1:1", delayChip: false });
  });
});

describe("tab follows", () => {
  test("the end waits for a painted frame of the new tab captured since the cue started", () => {
    const { tracker, advance } = setup();
    const opening = follow(1);

    tracker.receive(opening);
    advance(700);
    tracker.receive(end(opening, { at: 2100 }));
    expect(tracker.snapshot()?.ended).toBe(false);

    // A frame of the old tab, or a frame of the new one from before the cue, doesn't count.
    tracker.painted("T1", 2200);
    tracker.painted("T2", 1950);
    expect(tracker.snapshot()?.ended).toBe(false);

    tracker.painted("T2", 2000);
    expect(tracker.snapshot()).toMatchObject({ ended: true, op: "new", from: "T1", tab: "T2" });
  });

  test("a frame of the new tab painted before the worker stamped its end counts", () => {
    const { tracker } = setup();
    const opening = follow(1);

    // The new tab streams its first frames while the worker's still is taken, so they are older
    // than the end.
    tracker.receive(opening);
    tracker.painted("T2", 2050);
    tracker.receive(end(opening, { at: 2200 }));
    expect(tracker.snapshot()?.ended).toBe(true);
  });

  test("with no frame, the end applies after 600 ms", () => {
    const { tracker, advance } = setup();
    const opening = follow(1);

    tracker.receive(opening);
    tracker.receive(end(opening, { at: 2100 }));
    advance(599);
    expect(tracker.snapshot()?.ended).toBe(false);
    advance(1);
    expect(tracker.snapshot()?.ended).toBe(true);
  });

  test("a tab change the pane doesn't follow ends at once", () => {
    const { tracker } = setup();
    const opening = { ...follow(1), follow: false };

    tracker.receive(opening);
    tracker.receive(end(opening, { at: 2100 }));
    expect(tracker.snapshot()?.ended).toBe(true);
  });
});

describe("tabs", () => {
  test("an activity clears once its tab and its source have both closed", () => {
    const { tracker } = setup();

    tracker.tabs(["T1", "T2"]);
    tracker.receive(
      start(1, { kind: "tab", op: "close", tab: "T1", from: "T2", label: "Closing Docs" }),
    );

    tracker.tabs(["T1"]);
    expect(tracker.snapshot()).not.toBeNull();

    tracker.tabs(["T3"]);
    expect(tracker.snapshot()).toBeNull();
  });

  test("an activity on a tab the browser hasn't listed yet waits for it", () => {
    const { tracker } = setup();

    tracker.tabs(["T1"]);
    tracker.receive(start(1, { tab: "T2" }));
    tracker.tabs(["T1"]);
    expect(tracker.snapshot()).not.toBeNull();

    tracker.tabs(["T1", "T2"]);
    tracker.tabs(["T1"]);
    expect(tracker.snapshot()).toBeNull();
  });
});

test("reset clears the activity and forgets the ids, so a resent start shows again", () => {
  const { tracker, views } = setup();
  const opening = start(4);

  tracker.receive(opening);
  tracker.reset();
  expect(tracker.snapshot()).toBeNull();
  expect(views.at(-1)).toBeNull();

  expect(tracker.receive(opening)).toBe(true);
  expect(tracker.snapshot()?.key).toBe("r1:4");
});

describe("thumbnails", () => {
  test("a done shot's thumbnail comes once the drag has played, outlives the next step, and goes after 2400 ms", () => {
    const { tracker, advance } = setup();
    const taking = shot(1);

    tracker.receive(taking);
    advance(50);
    tracker.receive(end(taking));
    tracker.receive(start(2, { kind: "navigate", label: "Opening example.com" }));
    expect(tracker.snapshot()?.kind).toBe("navigate");
    expect(tracker.thumbnailSnapshot()).toBeNull();
    expect(tracker.thumbnailShot()).toBe("r1:1");

    advance(669);
    expect(tracker.thumbnailSnapshot()).toBeNull();
    advance(1);
    expect(tracker.thumbnailSnapshot()).toEqual({ key: "r1:1", tab: "T1", evidence: false });

    advance(2399);
    expect(tracker.thumbnailSnapshot()).not.toBeNull();
    advance(1);
    expect(tracker.thumbnailSnapshot()).toBeNull();
    expect(tracker.thumbnailShot()).toBeUndefined();
  });

  test("a failed shot has no thumbnail; a newer shot's replaces the last; a reset drops it", () => {
    const { tracker, advance } = setup();
    const failing = shot(1);

    tracker.receive(failing);
    advance(800);
    tracker.receive(end(failing, { outcome: "failed" }));
    advance(800);
    expect(tracker.thumbnailSnapshot()).toBeNull();

    const first = shot(2);
    tracker.receive(first);
    advance(800);
    tracker.receive(end(first));
    advance(0);
    expect(tracker.thumbnailSnapshot()?.key).toBe("r1:2");

    const second = shot(3, { evidence: true });
    tracker.receive(second);
    advance(800);
    tracker.receive(end(second));
    advance(0);
    expect(tracker.thumbnailSnapshot()).toEqual({ key: "r1:3", tab: "T1", evidence: true });

    tracker.reset();
    expect(tracker.thumbnailSnapshot()).toBeNull();
    advance(5000);
    expect(tracker.thumbnailSnapshot()).toBeNull();
  });
});
