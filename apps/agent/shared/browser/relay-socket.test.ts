import { expect, test } from "bun:test";
import { RELAY_CLOSE, relayServerMessage, type RelayFrame } from "@comp/core/browser-relay";
import { createMemoryRelayStore } from "./relay-memory.ts";
import type { RelaySocket } from "@comp/core/browser-relay/link";
import { TestRelaySocket } from "./relay-test-socket.ts";
import type { RelayAdmission, RelaySocketOptions } from "./relay-socket.ts";

const lease = "a".repeat(32);
const id = "b".repeat(32);
const end: RelayFrame = { type: "end", id };
const admitted = async (): Promise<RelayAdmission> => ({ ok: true });

function connect(
  store: RelaySocketOptions["store"],
  side: "desktop" | "sandbox",
  options: Partial<RelaySocketOptions> = {},
) {
  const socket = new TestRelaySocket({ store, session: "ses", side, admit: admitted, ...options });
  const view: RelaySocket = socket;
  const messages: ReturnType<typeof relayServerMessage.parse>[] = [];

  const closed = new Promise<{ code: number }>((resolve) =>
    view.addEventListener("close", (event) =>
      resolve({ code: "code" in event ? Number(event.code) : 1006 }),
    ),
  );

  view.addEventListener("message", (event) =>
    messages.push(
      relayServerMessage.parse(JSON.parse("data" in event ? String(event.data) : "null")),
    ),
  );

  const opened = new Promise<void>((resolve) => socket.addEventListener("open", () => resolve()));

  return { socket, messages, closed, opened };
}

async function until(check: () => boolean) {
  // oxlint-disable-next-line no-await-in-loop -- polls a test condition
  for (let tries = 0; tries < 200 && !check(); tries++) await Bun.sleep(5);

  expect(check()).toBe(true);
}

test("a batch is acknowledged, and pushed to the other side as soon as it's stored", async () => {
  const { store } = createMemoryRelayStore();
  const desktop = connect(store, "desktop");
  const sandbox = connect(store, "sandbox");
  await Promise.all([desktop.opened, sandbox.opened]);

  desktop.socket.send(JSON.stringify({ t: "down", lease, ack: 0, hello: true }));
  sandbox.socket.send(JSON.stringify({ t: "down", lease, ack: 0, hello: true }));
  // Each end's first answer is a keepalive, so it knows it's connected.
  await until(() => desktop.messages.length > 0 && sandbox.messages.length > 0);

  sandbox.socket.send(JSON.stringify({ t: "up", lease, seq: 1, frames: [end] }));
  sandbox.socket.send(JSON.stringify({ t: "up", lease, seq: 2, frames: [{ type: "close", id }] }));
  await until(() => sandbox.messages.filter((message) => message.t === "ack").length === 2);
  await until(() => desktop.messages.some((message) => message.t === "down" && message.seq === 1));

  // One batch in flight: the second waits for the first's acknowledgement.
  await Bun.sleep(20);
  expect(desktop.messages.some((message) => message.t === "down" && message.seq === 2)).toBe(false);
  desktop.socket.send(JSON.stringify({ t: "down", lease, ack: 1 }));
  await until(() => desktop.messages.some((message) => message.t === "down" && message.seq === 2));
});

test("a dropped socket loses nothing: the next one resends what wasn't acknowledged", async () => {
  const { store } = createMemoryRelayStore();
  await store.up("ses", "sandbox", { lease, seq: 1, frames: [end] });

  const first = connect(store, "desktop");
  await first.opened;
  first.socket.send(JSON.stringify({ t: "down", lease, ack: 0, hello: true }));
  await until(() => first.messages.some((message) => message.t === "down" && message.seq === 1));
  first.socket.drop();

  const second = connect(store, "desktop");
  await second.opened;
  second.socket.send(JSON.stringify({ t: "down", lease, ack: 0 }));
  await until(() => second.messages.some((message) => message.t === "down" && message.seq === 1));
});

test("a refused lease names the desktop's lease and closes with the conflict code", async () => {
  const { store } = createMemoryRelayStore();
  const desktopLease = "c".repeat(32);

  const sandbox = connect(store, "sandbox", {
    admit: async () => ({ ok: false, code: RELAY_CLOSE.conflict, lease: desktopLease }),
  });

  await sandbox.opened;
  sandbox.socket.send(JSON.stringify({ t: "down", lease, ack: 0 }));
  expect((await sandbox.closed).code).toBe(RELAY_CLOSE.conflict);
  expect(sandbox.messages).toEqual([{ t: "lease", lease: desktopLease }]);
});

test("keepalives carry the desktop's extras, keep the lease's state, and recheck it", async () => {
  const { store, kept } = createMemoryRelayStore();
  let checks = 0;

  const desktop = connect(store, "desktop", {
    admit: async () => {
      checks++;

      return checks > 2 ? { ok: false, code: RELAY_CLOSE.conflict } : { ok: true };
    },
    extras: async () => ({ browser: true }),
    keepaliveMs: 10,
    checkMs: 30,
  });

  await desktop.opened;
  desktop.socket.send(JSON.stringify({ t: "down", lease, ack: 0, hello: true }));
  await until(() => desktop.messages.length >= 2);
  expect(desktop.messages[0]).toEqual({ t: "down", lease, seq: 0, frames: [], browser: true });
  // An idle socket runs no relay script, so the keepalive keeps the batches from expiring.
  expect(kept).toContain(`ses:${lease}`);
  // Another desktop took the lease: the periodic check closes this one.
  expect((await desktop.closed).code).toBe(RELAY_CLOSE.conflict);
});

test("a frame that isn't the protocol closes the socket", async () => {
  const { store } = createMemoryRelayStore();
  const desktop = connect(store, "desktop");
  await desktop.opened;
  desktop.socket.send("not json");
  expect((await desktop.closed).code).toBe(1002);
});
