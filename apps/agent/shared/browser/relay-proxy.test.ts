import { expect, test } from "bun:test";
import { connect, type Socket } from "node:net";
import { once } from "node:events";
import {
  RELAY_CLOSE,
  RelayWire,
  relayDown,
  relayUp,
  type RelayFrame,
} from "@comp/core/browser-relay";
import { runRelayLink } from "@comp/core/browser-relay/link";
import { createMemoryRelayStore } from "./relay-memory.ts";
import { sandboxMayUse } from "./relay.ts";
import { TestRelaySocket } from "./relay-test-socket.ts";
import { startRelayProxy } from "./relay-proxy.ts";

function read(socket: Socket) {
  return new Promise<Buffer>((resolve) => socket.once("data", resolve));
}

/**
 * The agent and the desktop in one: uplinks reach the desktop's wire at once, and downlinks
 * answer with the desktop's next batch, or wait for one (a short hold).
 */
function fakeDesktop(lease: string, onFrame: (frame: RelayFrame, desktop: RelayWire) => void) {
  const calls = { up: 0, down: 0 };
  const state = { desktop: new RelayWire(lease) };

  const request = async (url: string, init: RequestInit) => {
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer scoped-token");
    const body = JSON.parse(String(init.body));
    const desktop = state.desktop;

    if (body.lease !== desktop.lease)
      return Response.json({ lease: desktop.lease }, { status: 409 });

    if (url.endsWith("/up")) {
      calls.up++;
      const packet = relayUp.parse(body);
      desktop.accept({ lease: desktop.lease, seq: packet.seq, frames: packet.frames }, (frame) =>
        onFrame(frame, desktop),
      );

      return Response.json({ ack: packet.seq });
    }

    calls.down++;
    const packet = relayDown.parse(body);
    desktop.acknowledge({ ack: packet.ack });
    let batch = desktop.up();

    if (!batch && !packet.hello) {
      await Promise.race([desktop.sendable(), Bun.sleep(200)]);
      batch = desktop.up();
    }

    return Response.json(
      batch
        ? { lease: desktop.lease, seq: batch.seq, frames: batch.frames }
        : { lease: desktop.lease, seq: packet.ack, frames: [] },
    );
  };

  return { request, calls, state };
}

async function handshake(port: number, clients: Socket[]) {
  const socket = connect({ host: "127.0.0.1", port });
  clients.push(socket);
  await once(socket, "connect");
  const greeting = read(socket);
  socket.write(Buffer.from([5, 1, 0]));
  expect(await greeting).toEqual(Buffer.from([5, 0]));
  const ready = read(socket);
  socket.write(
    Buffer.concat([
      Buffer.from([5, 1, 0, 3, 11]),
      Buffer.from("example.com"),
      Buffer.from([32, 251]),
    ]),
  );
  expect((await ready)[1]).toBe(0);

  return socket;
}

const admit = async () => ({ ok: true }) as const;
const refuseHttp = async () => new Response(null, { status: 503 });

async function until(check: () => boolean) {
  // oxlint-disable-next-line no-await-in-loop -- polls a test condition
  for (let tries = 0; tries < 600 && !check(); tries++) await Bun.sleep(10);

  expect(check()).toBe(true);
}

test("sandbox SOCKS proxy tunnels bytes, accepts a new desktop lease, and closes clients", async () => {
  let opens = 0;

  const agent = fakeDesktop("a".repeat(32), (frame, desktop) => {
    if (frame.type === "open") {
      expect(frame.host).toBe("example.com");
      expect(frame.port).toBe(8443);
      opens++;
      desktop.push({ type: "ready", id: frame.id });
    } else if (frame.type === "data") desktop.push(frame);
  });

  const proxy = await startRelayProxy(
    "https://agent.example/relay",
    "scoped-token",
    "a".repeat(32),
    agent.request,
    null,
  );

  const port = Number(new URL(proxy.url).port);
  const clients: Socket[] = [];

  try {
    await until(proxy.connected);
    const first = await handshake(port, clients);
    const echoed = read(first);
    first.write(Buffer.from([0, 1, 255, 22, 3, 1]));
    expect(await echoed).toEqual(Buffer.from([0, 1, 255, 22, 3, 1]));
    const closed = once(first, "close");
    agent.state.desktop = new RelayWire("b".repeat(32));
    await closed;
    await until(proxy.connected);
    const second = await handshake(port, clients);
    expect(opens).toBe(2);
    const finalClose = once(second, "close");
    proxy.close();
    await finalClose;
  } finally {
    proxy.close();

    for (const client of clients) client.destroy();
  }
}, 10000);

test("an idle proxy only waits on the downlink, and sends without waiting for it", async () => {
  const agent = fakeDesktop("a".repeat(32), (frame, desktop) => {
    if (frame.type === "open") desktop.push({ type: "ready", id: frame.id });
  });

  const proxy = await startRelayProxy(
    "https://agent.example/relay",
    "scoped-token",
    "a".repeat(32),
    agent.request,
    null,
  );

  const clients: Socket[] = [];

  try {
    await until(proxy.connected);
    await Bun.sleep(500);
    // Holds of 200 ms: a few downlinks and no uplinks while nothing moves.
    expect(agent.calls.up).toBe(0);
    expect(agent.calls.down).toBeLessThanOrEqual(5);
    await handshake(Number(new URL(proxy.url).port), clients);
    expect(agent.calls.up).toBe(1);
  } finally {
    proxy.close();

    for (const client of clients) client.destroy();
  }
}, 10000);

test("over WebSockets, a SOCKS connection reaches the desktop and back with no HTTP", async () => {
  const { store } = createMemoryRelayStore();
  const lease = "a".repeat(32);
  const desktopWire = new RelayWire(lease);
  const stop = new AbortController();
  let posts = 0;

  const countHttp = async () => {
    posts++;

    return new Response(null, { status: 503 });
  };

  // The desktop end: echoes what the browser sends, as the website would.
  const desktop = runRelayLink({
    wire: () => desktopWire,
    receive: (frame) => {
      if (frame.type === "open") desktopWire.push({ type: "ready", id: frame.id });
      else if (frame.type === "data") desktopWire.push(frame);
    },
    drained: () => {},
    answered: () => {},
    post: countHttp,
    socket: async () => new TestRelaySocket({ store, session: "ses", side: "desktop", admit }),
    refused: () => "retry",
    unreachable: () => false,
    signal: stop.signal,
  }).catch(() => undefined);

  const proxy = await startRelayProxy(
    "https://agent.example/relay",
    "scoped-token",
    lease,
    countHttp,
    () => new TestRelaySocket({ store, session: "ses", side: "sandbox", admit }),
  );

  const clients: Socket[] = [];

  try {
    await until(proxy.connected);
    const socket = await handshake(Number(new URL(proxy.url).port), clients);
    const echoed = read(socket);
    socket.write(Buffer.from([7, 7, 7]));
    expect(await echoed).toEqual(Buffer.from([7, 7, 7]));
    expect(posts).toBe(0);
  } finally {
    proxy.close();
    stop.abort();
    await desktop;

    for (const client of clients) client.destroy();
  }
}, 10000);

test("a restarted sandbox worker on the old lease gets the desktop onto a new one, then works", async () => {
  const { store } = createMemoryRelayStore();
  const stop = new AbortController();
  // The desktop's current lease, as the agent stores it when a desktop says hello.
  let desktopLease = "a".repeat(32);
  let desktopWire = new RelayWire(desktopLease);
  let rotations = 0;

  const desktop = runRelayLink({
    wire: () => desktopWire,
    receive: (frame) => {
      if (frame.type === "open") desktopWire.push({ type: "ready", id: frame.id });
      else if (frame.type === "data") desktopWire.push(frame);
    },
    drained: () => {},
    // As the desktop app does: a rotation starts a new wire with a new lease.
    answered: (answer) => {
      if (answer.rotate && answer.lease === desktopWire.lease) {
        rotations++;
        desktopWire.close();
        desktopWire = new RelayWire(String(rotations).repeat(32).slice(0, 32));
      }
    },
    post: refuseHttp,
    socket: async () =>
      new TestRelaySocket({
        store,
        session: "ses",
        side: "desktop",
        admit: async (claim) => {
          if (claim.hello) desktopLease = claim.lease;

          return { ok: true };
        },
        extras: async (lease) => ({ rotate: await store.rotating("ses", lease) }),
        checkMs: 20,
      }),
    refused: () => "retry",
    unreachable: () => false,
    signal: stop.signal,
  }).catch(() => undefined);

  // The sandbox route's rules: the desktop's lease, and no fresh wire on a used lease.
  const sandboxSocket = () =>
    new TestRelaySocket({
      store,
      session: "ses",
      side: "sandbox",
      admit: async (claim) => {
        if (claim.lease !== desktopLease)
          return { ok: false, code: RELAY_CLOSE.conflict, lease: desktopLease };

        return (await sandboxMayUse(store, "ses", claim))
          ? { ok: true }
          : { ok: false, code: RELAY_CLOSE.conflict };
      },
    });

  const clients: Socket[] = [];

  async function echo(proxy: Awaited<ReturnType<typeof startRelayProxy>>) {
    await until(proxy.connected);
    const socket = await handshake(Number(new URL(proxy.url).port), clients);
    const echoed = read(socket);
    socket.write(Buffer.from([1, 2, 3]));
    expect(await echoed).toEqual(Buffer.from([1, 2, 3]));
  }

  const first = await startRelayProxy(
    "https://a.example/r",
    "t",
    "a".repeat(32),
    refuseHttp,
    sandboxSocket,
  );

  try {
    await echo(first);
    // The worker dies; the next one starts with the lease from its environment, now used.
    first.close();

    const second = await startRelayProxy(
      "https://a.example/r",
      "t",
      "a".repeat(32),
      refuseHttp,
      sandboxSocket,
    );

    try {
      await echo(second);
      expect(rotations).toBe(1);
      expect(desktopLease).not.toBe("a".repeat(32));
    } finally {
      second.close();
    }
  } finally {
    first.close();
    stop.abort();
    await desktop;

    for (const client of clients) client.destroy();
  }
}, 15000);
