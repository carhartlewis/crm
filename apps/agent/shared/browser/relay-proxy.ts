// Copied into the sandbox together with the shared wire and socket implementations.
import { createServer, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { randomBytes } from "node:crypto";
import { RELAY_STALE_MS, RelayWire, type RelayDown, type RelayUp } from "./wire.ts";
import { runRelayLink, type RelaySocket } from "./link.ts";
import { RelaySockets, memoryStreams, readLines } from "./sockets.ts";

/** A WebSocket with the browser's token. The sandbox runs Bun, whose WebSocket takes headers. */
function tokenSocket(url: string, token: string): RelaySocket {
  return Reflect.construct(WebSocket, [url, { headers: { authorization: `Bearer ${token}` } }]);
}

export async function startRelayProxy(
  endpoint: string,
  token: string,
  lease: string,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
  /** Opens the relay WebSocket with the browser's token; null uses HTTP long polling only. */
  openSocket: ((url: string, token: string) => RelaySocket) | null = tokenSocket,
) {
  let wire = new RelayWire(lease);

  const sockets = new RelaySockets(
    (frame) => wire.push(frame),
    () => wire.backlog,
  );

  let connected = false;
  const abort = new AbortController();
  /** Streams this process opened itself, waiting for the desktop's `ready`. */
  const opening = new Map<string, () => void>();
  const clients = new Set<Socket>();

  const server = createServer({ allowHalfOpen: true }, (socket) => {
    if (!connected || sockets.sockets.size >= 32) {
      socket.destroy();

      return;
    }

    clients.add(socket);
    socket.once("close", () => clients.delete(socket));
    const id = randomBytes(16).toString("hex");
    let greeting = true;
    let buffered = Buffer.alloc(0);
    socket.setTimeout(10000, () => socket.destroy());
    socket.on("error", () => socket.destroy());

    function handshake(data: Buffer) {
      buffered = Buffer.concat([buffered, data]);

      if (buffered.length > 1024) {
        socket.destroy();

        return;
      }

      if (greeting) {
        if (buffered.length < 2 || buffered.length < 2 + buffered[1]!) return;

        if (buffered[0] !== 5 || !buffered.subarray(2, 2 + buffered[1]!).includes(0)) {
          socket.destroy();

          return;
        }

        buffered = buffered.subarray(2 + buffered[1]!);
        socket.write(Buffer.from([5, 0]));
        greeting = false;
      }

      if (buffered.length < 5) return;

      // Domain names resolve on the desktop. Literal IPs receive the same destination checks.
      if (buffered[0] !== 5 || buffered[1] !== 1 || buffered[2] !== 0) {
        socket.destroy();

        return;
      }

      const kind = buffered[3];
      const length = kind === 3 ? buffered[4]! : kind === 1 ? 4 : kind === 4 ? 16 : 0;
      const offset = kind === 3 ? 5 : 4;

      if (!length) {
        socket.destroy();

        return;
      }

      if (buffered.length < offset + length + 2) return;
      const bytes = buffered.subarray(offset, offset + length);

      const host =
        kind === 3
          ? bytes.toString("utf8")
          : kind === 1
            ? [...bytes].join(".")
            : Array.from({ length: 8 }, (_, index) =>
                bytes.readUInt16BE(index * 2).toString(16),
              ).join(":");

      const port = buffered.readUInt16BE(offset + length);

      if (port === 0 || buffered.length !== offset + length + 2) {
        socket.destroy();

        return;
      }

      socket.off("data", handshake);

      try {
        sockets.add(id, socket);
        wire.push({ type: "open", id, host, port });
      } catch {
        socket.destroy();
      }
    }

    socket.on("data", handshake);
  });

  server.maxConnections = 32;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();

  if (!address || !(address instanceof Object)) throw new Error("Browser proxy failed to bind");

  const post = (path: "up" | "down", body: RelayUp | RelayDown, signal: AbortSignal) =>
    request(`${endpoint}/${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });

  // Never falls back to a direct connection: without the desktop, requests fail.
  const link = runRelayLink({
    wire: () => wire,
    receive: (frame) => {
      if (frame.type === "ready") {
        const ready = opening.get(frame.id);
        opening.delete(frame.id);

        if (ready) ready();
        else sockets.sockets.get(frame.id)?.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
      } else {
        if (frame.type === "close") opening.delete(frame.id);
        sockets.receive(frame);
      }
    },
    drained: () => sockets.drain(),
    answered: () => {
      connected = true;
    },
    post,
    socket: openSocket
      ? async () => {
          const url = new URL(`${endpoint}/ws`);
          url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

          return openSocket(url.href, token);
        }
      : null,
    // The desktop reconnected under a new lease: old streams close and a new wire starts.
    refused: (_status, named) => {
      connected = false;

      if (named && named !== wire.lease) {
        sockets.close();
        wire.close();
        wire = new RelayWire(named);
      }

      return "retry";
    },
    unreachable: (ms) => {
      connected = false;

      if (ms > RELAY_STALE_MS) sockets.close();

      return false;
    },
    signal: abort.signal,
  }).catch(() => undefined);

  return {
    url: `socks5://127.0.0.1:${address.port}`,
    connected: () => connected,
    /**
     * A stream to `host`:`port` on the desktop, opened by this process rather than the browser:
     * the native browser's CDP (ADR 0049). Resolves once the desktop accepts it.
     */
    openStream(host: string, port: number) {
      const [local, remote] = memoryStreams();
      const id = randomBytes(16).toString("hex");
      const { promise, resolve, reject } = Promise.withResolvers<typeof local>();

      opening.set(id, () => resolve(local));
      remote.once("close", () => {
        if (opening.delete(id)) reject(new Error("The desktop refused the stream"));
      });
      sockets.add(id, remote);
      wire.push({ type: "open", id, host, port });

      return promise;
    },
    close: () => {
      abort.abort();
      wire.close();
      sockets.close();

      for (const client of clients) client.destroy();
      server.close();
      void link;
    },
  };
}

/** Where the desktop answers with its native browser's CDP (NATIVE_CDP_HOST, ADR 0049). */
const NATIVE_CDP = { host: "native-cdp.comp.invalid", port: 9222 } as const;

/** NATIVE_CONTROL_PORT: the worker tells the desktop who has the browser. */
export const NATIVE_CONTROL = { host: NATIVE_CDP.host, port: 9223 } as const;

/**
 * A loopback CDP endpoint for agent-browser (`connect ws://127.0.0.1:<port>/devtools/browser/comp`)
 * whose browser is the desktop's native one (ADR 0049). Each WebSocket becomes one relay stream,
 * one CDP message per line; the desktop answers browser-level methods and drives its webviews.
 */
export function startNativeCdp(relay: { openStream(host: string, port: number): Promise<Duplex> }) {
  const version = {
    Browser: "Chrome/Comp AI",
    "Protocol-Version": "1.3",
    webSocketDebuggerUrl: "",
  };

  let url = "";

  const server = Bun.serve<{ stream?: Duplex; queue: string[] }>({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request, bun): Response | undefined {
      const path = new URL(request.url).pathname;

      if (path === "/json/version" || path === "/json/version/")
        return Response.json({ ...version, webSocketDebuggerUrl: url });

      if (path === "/json" || path === "/json/list") return Response.json([]);

      if (path.startsWith("/devtools/") && bun.upgrade(request, { data: { queue: [] } }))
        return undefined;

      return new Response(null, { status: 404 });
    },
    websocket: {
      maxPayloadLength: 64 * 1024 * 1024,
      open(socket) {
        relay.openStream(NATIVE_CDP.host, NATIVE_CDP.port).then(
          (stream) => {
            socket.data.stream = stream;
            readLines(stream, (line) => socket.send(line));
            stream.once("close", () => socket.close(1011, "desktop closed"));

            for (const message of socket.data.queue.splice(0)) stream.write(`${message}\n`);

            return stream;
          },
          () => socket.close(1011, "desktop unavailable"),
        );
      },
      message(socket, message) {
        const text = String(message);

        if (socket.data.stream) socket.data.stream.write(`${text}\n`);
        else socket.data.queue.push(text);
      },
      close(socket) {
        socket.data.stream?.destroy();
      },
    },
  });

  url = `ws://127.0.0.1:${server.port}/devtools/browser/comp`;

  return { url, close: () => server.stop(true) };
}
