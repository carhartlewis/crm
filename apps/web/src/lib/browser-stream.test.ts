import { expect, test } from "bun:test";
import { encodeFrame, type BrowserState } from "@comp/core/browser-stream";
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
  owner: "agent",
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

  const stream = createBrowserStream("/api/chats/c/agent/eve/v1/browser/s", {
    ticket,
    open: (url) => {
      const socket = new FakeSocket();
      sockets.push({ url, socket });

      return socket;
    },
    schedule: (flush) => flushes.push(flush),
    setTimer: (run) => {
      timers.push(run);

      return setTimeout(() => {}, 0);
    },
  });

  return { stream, sockets, flushes, timers };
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
