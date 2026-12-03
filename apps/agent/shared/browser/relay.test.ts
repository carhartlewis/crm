import { expect, test } from "bun:test";
import { RELAY_QUEUE_BATCHES, RelayCongested, type RelayFrame } from "@comp/core/browser-relay";
import { createMemoryRelayStore } from "./relay-memory.ts";
import { sharedSubscriptions, waitForDown, wakeChannel } from "./relay.ts";

const lease = "a".repeat(32);
const id = "b".repeat(32);
const end: RelayFrame = { type: "end", id };
const live = () => new AbortController().signal;

test("an uplink is delivered in order, and a repeated seq is stored once", async () => {
  const { store } = createMemoryRelayStore();

  expect(await store.up("ses", "sandbox", { lease, seq: 1, frames: [end] })).toEqual({ ack: 1 });
  expect(await store.up("ses", "sandbox", { lease, seq: 1, frames: [end] })).toEqual({ ack: 1 });
  await store.up("ses", "sandbox", { lease, seq: 2, frames: [{ type: "close", id }] });

  const first = await waitForDown(store, "ses", "desktop", { lease, ack: 0 }, live());
  expect(first.seq).toBe(1);
  const second = await waitForDown(store, "ses", "desktop", { lease, ack: 1 }, live());
  expect(second).toEqual({ lease, seq: 2, frames: [{ type: "close", id }] });
});

test("sequence gaps and congestion are refused", async () => {
  const { store } = createMemoryRelayStore();

  expect(store.up("ses", "desktop", { lease, seq: 2, frames: [end] })).rejects.toThrow("gap");

  for (let seq = 1; seq <= RELAY_QUEUE_BATCHES; seq++)
    // oxlint-disable-next-line no-await-in-loop -- batches are stored in seq order
    await store.up("ses", "desktop", { lease, seq, frames: [end] });

  expect(
    store.up("ses", "desktop", { lease, seq: RELAY_QUEUE_BATCHES + 1, frames: [end] }),
  ).rejects.toBeInstanceOf(RelayCongested);
});

test("a waiting downlink answers as soon as the other side sends", async () => {
  const { store, listeners } = createMemoryRelayStore();
  const started = performance.now();
  const waiting = waitForDown(store, "ses", "sandbox", { lease, ack: 0 }, live(), 5000);

  await Bun.sleep(10);
  expect(listeners.has(wakeChannel("ses", lease, "desktop"))).toBe(true);
  await store.up("ses", "desktop", { lease, seq: 1, frames: [end] });

  expect((await waiting).frames).toEqual([end]);
  expect(performance.now() - started).toBeLessThan(1000);
  // The last waiter left, so the channel is no longer subscribed.
  await Bun.sleep(0);
  expect(listeners.size).toBe(0);
});

test("a downlink answers with no frames when the hold runs out or the request ends", async () => {
  const { store } = createMemoryRelayStore();

  expect(await waitForDown(store, "ses", "desktop", { lease, ack: 3 }, live(), 20)).toEqual({
    lease,
    seq: 3,
    frames: [],
  });

  const abort = new AbortController();
  const waiting = waitForDown(store, "ses", "desktop", { lease, ack: 0 }, abort.signal, 5000);
  await Bun.sleep(10);
  abort.abort();
  expect((await waiting).frames).toEqual([]);
});

test("a batch stored between the first read and the subscribe is still delivered", async () => {
  const { store } = createMemoryRelayStore();
  let reads = 0;
  const down = store.down;

  // The other side sends right after the first (empty) read, before anyone listens.
  store.down = async (...args) => {
    const answer = await down(...args);

    if (reads++ === 0) await store.up("ses", "desktop", { lease, seq: 1, frames: [end] });

    return answer;
  };

  const answer = await waitForDown(store, "ses", "sandbox", { lease, ack: 0 }, live(), 5000);
  expect(answer.frames).toEqual([end]);
});

test("waiters share one subscription per channel and resubscribe after the last leaves", async () => {
  const calls: string[] = [];
  let listener: (() => void) | undefined;

  const subscribe = sharedSubscriptions({
    subscribe: async (channel, wake) => {
      calls.push(`subscribe ${channel}`);
      listener = wake;
    },
    unsubscribe: async (channel) => {
      calls.push(`unsubscribe ${channel}`);
    },
  });

  let woken = 0;
  const leaveA = await subscribe("c", () => woken++);
  const leaveB = await subscribe("c", () => woken++);
  listener?.();
  expect(woken).toBe(2);
  leaveA();
  leaveB();
  const leaveC = await subscribe("c", () => woken++);
  leaveC();
  await Bun.sleep(0);
  expect(calls).toEqual(["subscribe c", "unsubscribe c", "subscribe c", "unsubscribe c"]);
});
