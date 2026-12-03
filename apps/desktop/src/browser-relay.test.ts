import { expect, test } from "bun:test";
import { createServer, connect } from "node:net";
import { once } from "node:events";
import { RelayWire, relayDown, relayUp, type RelayFrame } from "@comp/core/browser-relay";
import {
  RELAY_BROWSER_GONE_MS,
  RELAY_UNWANTED_MS,
  relayUnused,
  startBrowserRelay,
} from "./browser-relay.ts";

const publicTarget = async () => ({ address: "93.184.216.34", family: 4 });

/**
 * The agent and the sandbox in one: uplinks reach the sandbox's wire at once, and downlinks
 * answer with its next batch, or wait for one (a short hold). `browser` is sent on every answer.
 */
function fakeSandbox(
  onFrame: (frame: RelayFrame, sandbox: RelayWire) => void,
  options: { browser?: () => boolean; hold?: number; status?: () => number } = {},
) {
  const calls = { up: 0, down: 0 };
  let sandbox: RelayWire | undefined;

  const request = async (url: string, init: RequestInit) => {
    const status = options.status?.() ?? 200;

    if (status !== 200) return new Response(null, { status });

    const body = JSON.parse(String(init.body));
    sandbox ??= new RelayWire(body.lease);
    const wire = sandbox;

    if (url.endsWith("/up")) {
      calls.up++;
      const packet = relayUp.parse(body);
      wire.accept({ lease: wire.lease, seq: packet.seq, frames: packet.frames }, (frame) =>
        onFrame(frame, wire),
      );

      return Response.json({ ack: packet.seq });
    }

    calls.down++;
    const packet = relayDown.parse(body);
    wire.acknowledge({ ack: packet.ack });
    let batch = wire.up();

    if (!batch && !packet.hello) {
      await Promise.race([wire.sendable(), Bun.sleep(options.hold ?? 200)]);
      batch = wire.up();
    }

    const browser = options.browser?.() ?? false;

    return Response.json(
      batch
        ? { lease: wire.lease, seq: batch.seq, frames: batch.frames, browser }
        : { lease: wire.lease, seq: packet.ack, frames: [], browser },
    );
  };

  return { request, calls, wire: () => sandbox };
}

test("desktop transports opaque bytes through a pinned TCP connection and closes on cancellation", async () => {
  const echo = createServer((socket) => socket.pipe(socket));
  echo.listen(0, "127.0.0.1");
  await once(echo, "listening");
  const address = echo.address();

  if (!address || !(address instanceof Object)) throw new Error("Missing fixture port");
  let received = "";
  let connected = 0;
  const abort = new AbortController();
  const id = "a".repeat(32);
  const bytes = Buffer.from([22, 3, 1, 0, 4, 0, 255, 1, 2]);
  const { promise: complete, resolve: finish } = Promise.withResolvers<void>();

  const agent = fakeSandbox((frame, sandbox) => {
    if (frame.type === "ready") sandbox.push({ type: "data", id, data: bytes.toString("base64") });

    if (frame.type === "data") {
      received += frame.data;
      finish();
    }
  });

  const relay = startBrowserRelay(
    "https://comp.example/relay",
    agent.request,
    abort.signal,
    publicTarget,
    () => {
      connected++;

      return connect({ host: "127.0.0.1", port: address.port, allowHalfOpen: true });
    },
    Date.now,
    null,
  );

  try {
    await relay.ready;
    agent.wire()?.push({ type: "open", id, host: "example.com", port: 443 });
    await complete;
    expect(Buffer.from(received, "base64")).toEqual(bytes);
    expect(connected).toBe(1);
  } finally {
    abort.abort();
    await relay.done.catch(() => undefined);
    await new Promise<void>((resolve) => echo.close(() => resolve()));
  }
}, 10000);

test("a private target is rejected without opening a device socket", async () => {
  const abort = new AbortController();
  const { promise: complete, resolve: finish } = Promise.withResolvers<void>();
  let dials = 0;

  const agent = fakeSandbox((frame) => {
    if (frame.type === "close") finish();
  });

  const relay = startBrowserRelay(
    "https://comp.example/relay",
    agent.request,
    abort.signal,
    undefined,
    () => {
      dials++;
      throw new Error("Must not dial");
    },
    Date.now,
    null,
  );

  try {
    await relay.ready;
    agent.wire()?.push({ type: "open", id: "b".repeat(32), host: "169.254.169.254", port: 80 });
    await complete;
    expect(dials).toBe(0);
  } finally {
    abort.abort();
    await relay.done.catch(() => undefined);
  }
}, 10000);

test("an idle relay registers at once, then only waits on the downlink", async () => {
  const abort = new AbortController();
  const agent = fakeSandbox(() => {}, { browser: () => true });
  const started = performance.now();

  const relay = startBrowserRelay(
    "https://comp.example/relay",
    agent.request,
    abort.signal,
    undefined,
    undefined,
    Date.now,
    null,
  );

  try {
    await relay.ready;
    // The hello downlink is answered without a hold.
    expect(performance.now() - started).toBeLessThan(150);
    expect(relay.browserSeenAt()).toBeNumber();
    await Bun.sleep(500);
    expect(agent.calls.up).toBe(0);
    expect(agent.calls.down).toBeLessThanOrEqual(5);
  } finally {
    abort.abort();
    await relay.done.catch(() => undefined);
  }
}, 10000);

test("a refused relay stops, as when the chat is deleted or the person signs out", async () => {
  let status = 200;
  const agent = fakeSandbox(() => {}, { hold: 20, status: () => status });

  const relay = startBrowserRelay(
    "https://comp.example/relay",
    agent.request,
    new AbortController().signal,
    undefined,
    undefined,
    Date.now,
    null,
  );

  await relay.ready;
  status = 404;
  expect(relay.done).rejects.toThrow("404");
}, 10000);

test("a relay outlives its chat view while the browser runs, then stops when unused", () => {
  const wantedAt = 0;
  const after = RELAY_UNWANTED_MS + 1;

  // A chat view still wants it.
  expect(relayUnused({ now: 1000, wantedAt, idle: true, browserSeenAt: undefined })).toBe(false);
  // Nothing wants it, and no browser ever ran.
  expect(relayUnused({ now: after, wantedAt, idle: true, browserSeenAt: undefined })).toBe(true);
  // A background turn's browser is running.
  expect(relayUnused({ now: after, wantedAt, idle: true, browserSeenAt: after - 1000 })).toBe(
    false,
  );
  // The browser stopped a minute ago.
  expect(
    relayUnused({
      now: after,
      wantedAt,
      idle: true,
      browserSeenAt: after - RELAY_BROWSER_GONE_MS - 1,
    }),
  ).toBe(true);
  // An open connection keeps it.
  expect(relayUnused({ now: after, wantedAt, idle: false, browserSeenAt: undefined })).toBe(false);
  // A heartbeat restarts the window.
  expect(
    relayUnused({ now: after, wantedAt: after - 5000, idle: true, browserSeenAt: undefined }),
  ).toBe(false);
});

test("the socket gets a ticket from the API first, and a refused ticket stops the relay", async () => {
  const urls: string[] = [];
  let ticketStatus = 200;

  const relay = startBrowserRelay(
    "https://comp.example/api/chats/cht_1/agent/eve/v1/browser/ses_1/relay",
    async (url, init) => {
      urls.push(`${init.method} ${url}`);

      return ticketStatus === 200
        ? Response.json({ ticket: "t1" })
        : new Response(null, { status: ticketStatus });
    },
    new AbortController().signal,
    undefined,
    undefined,
    Date.now,
    (url) => {
      urls.push(`WS ${url}`);
      // The deleted chat: the next ticket is refused.
      ticketStatus = 404;
      throw new Error("no network in tests");
    },
  );

  expect(relay.done).rejects.toThrow("404");
  await relay.done.catch(() => undefined);
  expect(urls.slice(0, 3)).toEqual([
    "POST https://comp.example/api/chats/cht_1/agent/eve/v1/browser/ses_1/relay/ticket",
    "WS wss://comp.example/api/chats/cht_1/agent/eve/v1/browser/ses_1/relay/ws?ticket=t1",
    "POST https://comp.example/api/chats/cht_1/agent/eve/v1/browser/ses_1/relay/ticket",
  ]);
}, 10000);

test("asked to rotate, the relay starts a new wire and says hello on a new lease", async () => {
  const abort = new AbortController();
  const bodies: { lease: string; hello?: boolean }[] = [];
  let rotate = true;

  const relay = startBrowserRelay(
    "https://comp.example/relay",
    async (_url, init) => {
      const body = JSON.parse(String(init.body));
      bodies.push(body);
      // The first answer asks for a new lease; later ones don't.
      const answer = { lease: body.lease, seq: 0, frames: [], rotate };
      rotate = false;

      return Response.json(answer);
    },
    abort.signal,
    undefined,
    undefined,
    Date.now,
    null,
  );

  try {
    await relay.ready;

    // oxlint-disable-next-line no-await-in-loop -- polls a test condition
    for (let tries = 0; tries < 100 && bodies.length < 2; tries++) await Bun.sleep(10);

    const [first, second] = bodies;
    expect(first?.hello).toBe(true);
    expect(second?.lease).not.toBe(first?.lease);
    expect(second?.hello).toBe(true);
  } finally {
    abort.abort();
    await relay.done.catch(() => undefined);
  }
});

test("a native relay says so, and hands the native CDP host to the browser without dialling", async () => {
  const abort = new AbortController();
  const id = "c".repeat(32);
  const downs: unknown[] = [];
  const { promise: answered, resolve: answer } = Promise.withResolvers<string>();
  let received = "";
  let dials = 0;

  const agent = fakeSandbox((frame, sandbox) => {
    if (frame.type === "ready")
      sandbox.push({ type: "data", id, data: Buffer.from('{"id":1}\n').toString("base64") });

    if (frame.type === "data") {
      received += Buffer.from(frame.data, "base64").toString();

      if (received.endsWith("\n")) answer(received);
    }
  });

  const request = (url: string, init: RequestInit) => {
    if (url.endsWith("/down")) downs.push(JSON.parse(String(init.body)));

    return agent.request(url, init);
  };

  const relay = startBrowserRelay(
    "https://comp.example/relay",
    request,
    abort.signal,
    publicTarget,
    () => {
      dials++;
      throw new Error("Must not dial");
    },
    Date.now,
    null,
    (stream) => {
      // An echo of each CDP line, as the CDP relay answers.
      stream.on("data", (chunk: Buffer) => stream.write(chunk));
    },
  );

  try {
    await relay.ready;
    expect(downs[0]).toMatchObject({ native: true });
    agent.wire()?.push({ type: "open", id, host: "native-cdp.comp.invalid", port: 9222 });
    expect(await answered).toBe('{"id":1}\n');
    expect(dials).toBe(0);
  } finally {
    abort.abort();
    await relay.done.catch(() => undefined);
  }
}, 10000);
