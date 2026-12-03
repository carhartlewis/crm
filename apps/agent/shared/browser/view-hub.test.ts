import { expect, test } from "bun:test";
import {
  decodeFrame,
  encodeFrame,
  type BrowserCommand,
  type BrowserState,
  type CommandResult,
} from "@comp/core/browser-stream";
import {
  COMMAND_WAKE,
  commandResultChannel,
  createMemoryBus,
  jsonMessage,
  toWorker,
} from "./bus.ts";
import { viewerSocketServer, workerSocketServer, type HubStore } from "./view-hub.ts";

const state: BrowserState = {
  connected: true,
  mode: "sandbox",
  network: "cloud",
  networkConnected: true,
  owner: "agent",
  cookiesImported: false,
  url: "https://example.com",
  title: "Example",
  tabs: [{ id: "T1", title: "Example", url: "https://example.com", active: true, agent: true }],
  updatedAt: 1,
};

const frame = (seq: number) =>
  encodeFrame({ seq, tab: "T1", width: 800, height: 600, at: seq }, new Uint8Array([seq]));

/** A peer that records what the hub sends it. */
function peer() {
  const sent: (string | Uint8Array)[] = [];

  return {
    sent,
    peer: { send: (data: string | Uint8Array) => sent.push(data), close: () => {} },
    frames: () =>
      sent.flatMap((data) => (data instanceof Uint8Array ? [decodeFrame(data)?.header.seq] : [])),
    json: () => sent.flatMap((data) => (data instanceof Uint8Array ? [] : [JSON.parse(data)])),
  };
}

function memoryStore() {
  const queue: BrowserCommand[] = [];
  const results: CommandResult[] = [];
  let stored: BrowserState | null = null;

  const store: HubStore = {
    readState: async () => stored,
    async writeState(next) {
      stored = next;

      return next;
    },
    nextCommand: async () => queue.shift() ?? null,
    completeCommand: async (result) => {
      results.push(result);
    },
  };

  return { store, queue, results };
}

const tick = (ms = 5) => Bun.sleep(ms);

test("frames reach a pane one at a time; the newest waits for its ack", async () => {
  const bus = createMemoryBus();
  const { store } = memoryStore();
  const worker = peer();
  const pane = peer();
  const workerServer = workerSocketServer(worker.peer, { session: "s", bus, store });
  const paneServer = viewerSocketServer(pane.peer, { session: "s", bus, store });
  await workerServer.start();
  await paneServer.start();

  await workerServer.message(frame(1));
  await workerServer.message(frame(2));
  await workerServer.message(frame(3));
  await tick();
  // 1 is in flight; 2 was replaced by 3 while it waited.
  expect(pane.frames()).toEqual([1]);

  await paneServer.message(JSON.stringify({ t: "ack", seq: 1 }));
  await tick();
  expect(pane.frames()).toEqual([1, 3]);

  // The ack went back to the worker, so the browser sends its next frame.
  expect(worker.json()).toContainEqual({ t: "ack", seq: 1 });
});

test("a new pane gets the state at once, and the worker is asked for the current frame", async () => {
  const bus = createMemoryBus();
  const { store } = memoryStore();
  const worker = peer();
  const workerServer = workerSocketServer(worker.peer, { session: "s", bus, store });
  await workerServer.start();
  await workerServer.message(JSON.stringify({ t: "state", state }));
  await tick();

  const pane = peer();
  await viewerSocketServer(pane.peer, { session: "s", bus, store }).start();
  await tick();
  expect(pane.json()[0]).toEqual({ t: "state", state });
  expect(worker.json()).toContainEqual({ t: "viewer" });
});

test("queued commands reach the worker when woken, and results wake the sender", async () => {
  const bus = createMemoryBus();
  const { store, queue, results } = memoryStore();
  const worker = peer();
  const workerServer = workerSocketServer(worker.peer, { session: "s", bus, store });
  await workerServer.start();

  const command: BrowserCommand = { id: "c1", expiresAt: 9e15, args: ["back"], source: "user" };
  queue.push(command);
  await bus.publish(toWorker("s"), jsonMessage(COMMAND_WAKE));
  await tick();
  expect(worker.json()).toContainEqual({ t: "command", command });

  const woken: Uint8Array[] = [];
  await bus.subscribe(commandResultChannel("s", "c1"), (message) => woken.push(message));
  await workerServer.message(
    JSON.stringify({ t: "result", result: { id: "c1", ok: true, output: "ok" } }),
  );
  await tick();
  expect(results).toEqual([{ id: "c1", ok: true, output: "ok" }]);
  expect(woken).toHaveLength(1);
});

test("a pane's input, settings and still requests go to the worker; junk doesn't", async () => {
  const bus = createMemoryBus();
  const { store } = memoryStore();
  const worker = peer();
  await workerSocketServer(worker.peer, { session: "s", bus, store }).start();
  const pane = viewerSocketServer(peer().peer, { session: "s", bus, store });
  await pane.start();

  const input = { type: "text", text: "hi" };
  await pane.message(JSON.stringify({ t: "input", input }));
  await pane.message(JSON.stringify({ t: "config", maxFps: 0 }));
  await pane.message(JSON.stringify({ t: "still" }));
  await pane.message(JSON.stringify({ t: "command", command: { args: ["eval", "x"] } }));
  await pane.message("not json");
  await tick();

  const received = worker.json().filter((message) => message.t !== "viewer");
  expect(received).toEqual([{ t: "input", input }, { t: "config", maxFps: 0 }, { t: "still" }]);
});

test("a pane that never acks stops getting frames, and another pane keeps its own", async () => {
  const bus = createMemoryBus();
  const { store } = memoryStore();
  const workerServer = workerSocketServer(peer().peer, { session: "s", bus, store });
  await workerServer.start();
  const stuck = peer();
  const live = peer();
  await viewerSocketServer(stuck.peer, { session: "s", bus, store }).start();
  const liveServer = viewerSocketServer(live.peer, { session: "s", bus, store });
  await liveServer.start();

  await workerServer.message(frame(1));
  await tick();
  await liveServer.message(JSON.stringify({ t: "ack", seq: 1 }));
  await workerServer.message(frame(2));
  await tick();

  expect(stuck.frames()).toEqual([1]);
  expect(live.frames()).toEqual([1, 2]);
});
