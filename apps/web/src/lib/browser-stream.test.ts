import { expect, test } from "bun:test";
import {
  ACTIVITY_TTL_MS,
  encodeFrame,
  type BrowserActivity,
  type BrowserPointer,
  type BrowserState,
} from "@comp/core/browser-stream";
import type { FramePainter } from "./browser-painter.ts";
import {
  createBrowserStream,
  pagePoint,
  StreamRefused,
  type BrowserStreamOptions,
  type StreamSocket,
} from "./browser-stream.ts";

const state = (active: string): BrowserState => ({
  connected: true,
  mode: "sandbox",
  network: "cloud",
  networkConnected: true,
  signin: null,
  cookiesImported: false,
  url: "https://example.com",
  title: "Example",
  viewport: { width: 800, height: 600 },
  tabs: ["T1", "T2"].map((id) => ({ id, title: id, url: "", active: id === active, agent: false })),
  updatedAt: 1,
});

/** A socket the test drives, recording what the stream sends. */
class FakeSocket extends EventTarget implements StreamSocket {
  binaryType: BinaryType = "blob";
  readyState = 0;
  readonly sent: unknown[] = [];

  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }

  send(data: string) {
    this.sent.push(JSON.parse(data));
  }

  serve(data: string | ArrayBuffer) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }

  close(code = 1000) {
    this.readyState = 3;
    this.dispatchEvent(new CloseEvent("close", { code }));
  }
}

function setup(ticket: BrowserStreamOptions["ticket"] = async () => "t1") {
  const sockets: { url: string; socket: FakeSocket }[] = [];
  const flushes: (() => void)[] = [];
  const timers: (() => void)[] = [];
  /** The same timers with when they are due, for tests that let time pass. */
  const due: { at: number; run: () => void }[] = [];
  const made: number[] = [];
  const revoked: string[] = [];
  const previews = { made, revoked };
  let clock = 0;

  const stream = createBrowserStream("/api/chats/c/agent/eve/v1/browser/s", {
    ticket,
    open: (url) => {
      const socket = new FakeSocket();
      sockets.push({ url, socket });

      return socket;
    },
    schedule: (flush) => flushes.push(flush),
    setTimer: (run, ms) => {
      timers.push(run);
      due.push({ at: clock + ms, run });

      return setTimeout(() => {}, 0);
    },
    now: () => clock,
    previewUrls: {
      create(jpeg) {
        previews.made.push(jpeg[0] ?? 0);

        return `blob:${jpeg[0] ?? 0}`;
      },
      revoke: (url) => previews.revoked.push(url),
    },
  });

  const tick = (ms: number) => {
    clock += ms;
  };

  /** Lets `ms` pass, running each timer that comes due, in order. */
  const advance = (ms: number) => {
    const until = clock + ms;

    for (;;) {
      const next = due.filter((timer) => timer.at <= until).toSorted((a, b) => a.at - b.at)[0];

      if (!next) break;

      due.splice(due.indexOf(next), 1);
      clock = Math.max(clock, next.at);
      next.run();
    }

    clock = until;
  };

  return { stream, sockets, flushes, timers, tick, advance, previews };
}

/** A painter that paints at once and records the first byte of each frame. */
function painter() {
  const painted: number[] = [];

  const value: FramePainter = {
    paint(jpeg, done) {
      painted.push(jpeg[0] ?? 0);
      done?.();
    },
    stop() {},
  };

  return { painted, painter: value };
}

const frame = (seq: number, tab: string) =>
  encodeFrame({ seq, tab, width: 800, height: 600, at: seq }, new Uint8Array([seq])).buffer;

const activity = (id: number, fields: Partial<BrowserActivity> = {}): string =>
  JSON.stringify({
    t: "activity",
    activity: {
      run: "r1",
      id,
      phase: "start",
      kind: "shot",
      tab: "T1",
      label: "Taking a screenshot",
      ttlMs: ACTIVITY_TTL_MS.shot,
      at: 10,
      ...fields,
    } satisfies BrowserActivity,
  });

const pointerAt = (sequence: number, tab = "T1"): string =>
  JSON.stringify({
    t: "pointer",
    pointer: { phase: "move", x: 10, y: 20, sequence, tab } satisfies BrowserPointer,
  });

/** A stream with an open socket and a painter, for the tests below. */
async function opened() {
  const harness = setup();
  const renders: (BrowserState | null)[] = [];
  harness.stream.subscribe(() => renders.push(harness.stream.snapshot()));
  await Bun.sleep(0);

  const { socket } = harness.sockets[0]!;
  socket.open();

  const { painted, painter: target } = painter();
  harness.stream.attach(target);

  return { ...harness, socket, painted, renders };
}

test("connects with a ticket, takes state for React, paints frames and acks them", async () => {
  const { stream, sockets } = setup();
  const renders: (BrowserState | null)[] = [];
  stream.subscribe(() => renders.push(stream.snapshot()));
  await Bun.sleep(0);

  const { socket, url } = sockets[0]!;
  expect(url).toContain("/view/ws?ticket=t1");
  socket.open();

  const { painted, painter: target } = painter();
  stream.attach(target);
  socket.serve(JSON.stringify({ t: "state", state: state("T1") }));
  socket.serve(frame(5, "T1"));

  expect(renders).toHaveLength(1);
  expect(painted).toEqual([5]);
  expect(socket.sent).toContainEqual({ t: "ack", seq: 5 });
});

test("switching tabs paints the tab's last frame at once, before the browser confirms", async () => {
  const { stream, sockets } = setup();
  stream.subscribe(() => {});
  await Bun.sleep(0);

  const { socket } = sockets[0]!;
  socket.open();
  const { painted, painter: target } = painter();
  stream.attach(target);
  socket.serve(JSON.stringify({ t: "state", state: state("T2") }));
  socket.serve(frame(2, "T2"));
  socket.serve(JSON.stringify({ t: "state", state: state("T1") }));
  socket.serve(frame(1, "T1"));

  stream.showTab("T2");
  expect(stream.visibleTab()).toBe("T2");
  expect(painted).toEqual([2, 1, 2]);

  // A frame of the tab the pane just left is kept, not drawn.
  socket.serve(frame(3, "T1"));
  expect(painted).toEqual([2, 1, 2]);

  // The browser caught up.
  socket.serve(JSON.stringify({ t: "state", state: state("T2") }));
  expect(stream.visibleTab()).toBe("T2");
});

test("pointer moves wait for the next frame and merge; a press sends them first", async () => {
  const { stream, sockets, flushes } = setup();
  stream.subscribe(() => {});
  await Bun.sleep(0);

  const { socket } = sockets[0]!;
  socket.open();

  const move = (x: number) =>
    stream.input({
      type: "mouse",
      event: "moved",
      x,
      y: 0,
      button: "none",
      clickCount: 0,
      modifiers: 0,
    });

  move(1);
  move(2);
  expect(flushes).toHaveLength(1);
  expect(socket.sent).toEqual([]);

  stream.input({
    type: "mouse",
    event: "pressed",
    x: 2,
    y: 0,
    button: "left",
    clickCount: 1,
    modifiers: 0,
  });
  expect(socket.sent).toMatchObject([
    { t: "input", input: { event: "moved", x: 2 } },
    { t: "input", input: { event: "pressed" } },
  ]);
});

test("a refused ticket ends the stream; the pane shows its empty state", async () => {
  const { stream, sockets } = setup(async () => {
    throw new StreamRefused(404);
  });

  const renders: (BrowserState | null)[] = [];
  stream.subscribe(() => renders.push(stream.snapshot()));
  await Bun.sleep(0);
  expect(sockets).toHaveLength(0);
  expect(renders).toEqual([null]);
});

test("a renewal reconnects at once; the stream hides the pane's frames while it's hidden", async () => {
  const { stream, sockets, timers } = setup();
  stream.subscribe(() => {});
  await Bun.sleep(0);

  sockets[0]!.socket.open();
  stream.setMaxFps(0);
  expect(sockets[0]!.socket.sent).toContainEqual({ t: "config", maxFps: 0 });

  sockets[0]!.socket.close(4000);
  timers.shift()?.();
  await Bun.sleep(0);
  expect(sockets).toHaveLength(2);
  // The new socket repeats the pane's setting.
  sockets[1]!.socket.open();
  expect(sockets[1]!.socket.sent).toContainEqual({ t: "config", maxFps: 0 });
});

test("a point on the drawn page maps to page pixels, clamped", () => {
  const rect = { left: 100, top: 50, width: 400, height: 300 };

  expect(pagePoint({ x: 300, y: 200 }, rect, { width: 800, height: 600 })).toEqual({
    x: 400,
    y: 300,
  });
  expect(pagePoint({ x: 0, y: 1000 }, rect, { width: 800, height: 600 })).toEqual({
    x: 0,
    y: 600,
  });
  expect(pagePoint({ x: 0, y: 0 }, { ...rect, width: 0 }, { width: 800, height: 600 })).toBeNull();
});

test("a pane that unsubscribes and subscribes again at once (React StrictMode) gets one live socket", async () => {
  const { stream, sockets } = setup();
  const seen: (BrowserState | null)[] = [];
  const listener = () => seen.push(stream.snapshot());

  // StrictMode in dev: subscribe, unsubscribe, subscribe, before the first ticket comes back.
  stream.subscribe(listener)();
  stream.subscribe(listener);
  await Bun.sleep(0);

  expect(sockets).toHaveLength(1);

  const [first] = sockets;

  first?.socket.open();
  first?.socket.serve(JSON.stringify({ t: "state", state: state("T1") }));
  expect(stream.snapshot()?.tabs[0]?.id).toBe("T1");
});

test("a socket closed by an earlier unsubscribe doesn't reconnect behind the new one", async () => {
  const { stream, sockets, timers } = setup();
  const unsubscribe = stream.subscribe(() => undefined);

  await Bun.sleep(0);
  sockets[0]?.socket.open();
  unsubscribe();
  stream.subscribe(() => undefined);
  await Bun.sleep(0);

  expect(sockets).toHaveLength(2);
  // The first socket's close event arrives late; it must not schedule another connection.
  sockets[0]?.socket.close(1000);
  expect(timers).toHaveLength(0);
});

test("an activity notifies the activity listeners and not the state listeners", async () => {
  const { stream, socket, renders } = await opened();
  let notified = 0;
  stream.subscribeActivity(() => notified++);

  socket.serve(activity(1));
  expect(notified).toBe(1);
  expect(renders).toHaveLength(0);
  expect(stream.activitySnapshot()).toMatchObject({
    key: "r1:1",
    kind: "shot",
    label: "Taking a screenshot",
  });

  // A malformed activity is dropped.
  socket.serve(JSON.stringify({ t: "activity", activity: { id: 2, kind: "dance" } }));
  expect(notified).toBe(1);
});

test("a cue that moves the page fades the agent's cursor on its tab; a new pointer brings it back", async () => {
  const { stream, socket } = await opened();
  let notified = 0;
  stream.subscribePointer(() => notified++);

  socket.serve(pointerAt(1));
  expect(stream.pointerSnapshot()?.gone).toBeUndefined();

  // A wait, or a cue on another tab, leaves the cursor alone.
  socket.serve(activity(1, { kind: "wait", label: "Waiting for the page" }));
  socket.serve(activity(2, { kind: "navigate", tab: "T2" }));
  expect(stream.pointerSnapshot()?.gone).toBeUndefined();
  expect(notified).toBe(1);

  socket.serve(activity(3, { kind: "scroll", direction: "down", label: "Scrolling down" }));
  expect(stream.pointerSnapshot()).toMatchObject({ sequence: 1, gone: true });
  expect(notified).toBe(2);

  socket.serve(pointerAt(2));
  expect(stream.pointerSnapshot()?.gone).toBeUndefined();

  // A tab change away from the cursor's tab fades it too.
  socket.serve(activity(4, { kind: "tab", op: "switch", tab: "T2", from: "T1" }));
  expect(stream.pointerSnapshot()?.gone).toBe(true);
});

test("the browser moving to a cached tab on its own paints that tab's last frame at once", async () => {
  const { socket, painted } = await opened();

  socket.serve(JSON.stringify({ t: "state", state: state("T1") }));
  socket.serve(frame(1, "T1"));
  // A frame of the agent's new tab comes before the browser switches to it.
  socket.serve(frame(2, "T2"));
  expect(painted).toEqual([1]);

  socket.serve(JSON.stringify({ t: "state", state: state("T2") }));
  expect(painted).toEqual([1, 2]);
});

test("a pick the browser hasn't confirmed yet isn't painted over", async () => {
  const { stream, socket, painted } = await opened();

  socket.serve(JSON.stringify({ t: "state", state: state("T1") }));
  socket.serve(frame(1, "T1"));
  socket.serve(JSON.stringify({ t: "state", state: state("T2") }));
  socket.serve(frame(2, "T2"));
  expect(painted).toEqual([1, 2]);

  stream.showTab("T1");
  expect(painted).toEqual([1, 2, 1]);

  // The browser moves to a third tab before it takes the pick: the pane keeps showing T1.
  socket.serve(frame(3, "T3"));

  const third = state("T2");
  third.tabs = [
    ...third.tabs.map((tab) => ({ ...tab, active: false })),
    { id: "T3", title: "T3", url: "", active: true, agent: true },
  ];
  socket.serve(JSON.stringify({ t: "state", state: third }));
  expect(painted).toEqual([1, 2, 1]);
  expect(stream.visibleTab()).toBe("T1");
});

test("a followed tab change ends once a frame of the new tab is painted", async () => {
  const { stream, socket } = await opened();
  const follow = { kind: "tab", op: "new", tab: "T2", from: "T1", follow: true } as const;

  socket.serve(JSON.stringify({ t: "state", state: state("T1") }));
  socket.serve(
    activity(1, { ...follow, label: "Opening a new tab", ttlMs: ACTIVITY_TTL_MS.tab, at: 2 }),
  );
  socket.serve(activity(1, { ...follow, phase: "end", outcome: "done", at: 5, ttlMs: 5000 }));
  expect(stream.activitySnapshot()?.ended).toBe(false);

  // A frame of the new tab from after the cue started counts, though the end was stamped later.
  socket.serve(JSON.stringify({ t: "state", state: state("T2") }));
  socket.serve(frame(4, "T2"));
  expect(stream.activitySnapshot()).toMatchObject({ ended: true, op: "new" });
});

test("sign-in doesn't clear the activity; the pane only hides it", async () => {
  const { stream, socket } = await opened();

  socket.serve(activity(1));
  socket.serve(
    JSON.stringify({
      t: "state",
      state: { ...state("T1"), signin: { url: "https://example.com/login", since: 1 } },
    }),
  );
  expect(stream.activitySnapshot()?.key).toBe("r1:1");
});

test("close clears the activity, and so does a new socket, which shows the resent start", async () => {
  const { stream, sockets, socket, timers } = await opened();
  let notified = 0;
  stream.subscribeActivity(() => notified++);

  socket.serve(activity(3));
  socket.close(4000);
  timers.at(-1)?.();
  await Bun.sleep(0);

  const next = sockets[1]!.socket;
  next.open();
  expect(stream.activitySnapshot()).toBeNull();

  // The worker sends its current activity to the new socket, with the same id.
  next.serve(activity(3));
  expect(stream.activitySnapshot()?.key).toBe("r1:3");
  expect(notified).toBe(3);

  stream.close();
  expect(stream.activitySnapshot()).toBeNull();
});

test("a done shot's thumbnail keeps the frame from its start and outlives the agent's next step", async () => {
  const { stream, socket, previews, advance } = await opened();

  socket.serve(JSON.stringify({ t: "state", state: state("T1") }));
  socket.serve(frame(4, "T1"));
  socket.serve(activity(1));
  expect(previews.made).toEqual([4]);
  expect(stream.thumbnailSnapshot()).toBeNull();

  // Frames during the shot don't change its image.
  socket.serve(frame(5, "T1"));
  socket.serve(activity(1, { phase: "end", outcome: "done" }));
  // The next step starts at once and replaces the shot's cue.
  socket.serve(activity(2, { kind: "navigate", label: "Opening example.com" }));
  expect(stream.activitySnapshot()?.kind).toBe("navigate");

  // The thumbnail still comes once the selection would have dragged open, with the shot's frame.
  advance(720);
  expect(stream.thumbnailSnapshot()).toEqual({ key: "r1:1", tab: "T1", evidence: false });
  expect(stream.previewSnapshot()).toEqual({ key: "r1:1", url: "blob:4" });
  expect(previews.revoked).toEqual([]);

  advance(2400);
  expect(stream.thumbnailSnapshot()).toBeNull();
  expect(stream.previewSnapshot()).toBeNull();
  expect(previews.revoked).toEqual(["blob:4"]);
});

test("a failed shot has no thumbnail and frees its frame once its cue goes", async () => {
  const { stream, socket, previews, advance } = await opened();

  socket.serve(JSON.stringify({ t: "state", state: state("T1") }));
  socket.serve(frame(4, "T1"));
  socket.serve(activity(1));
  socket.serve(activity(1, { phase: "end", outcome: "failed" }));
  socket.serve(activity(2, { kind: "scroll", label: "Scrolling down", direction: "down" }));
  advance(3000);
  expect(stream.thumbnailSnapshot()).toBeNull();
  expect(previews.revoked).toEqual(["blob:4"]);
});

test("a shot on a tab with no frame yet has no thumbnail", async () => {
  const { stream, socket } = await opened();

  socket.serve(JSON.stringify({ t: "state", state: state("T1") }));
  socket.serve(activity(1, { tab: "T2" }));
  expect(stream.activitySnapshot()?.kind).toBe("shot");
  expect(stream.previewSnapshot()).toBeNull();
});
