// Copied into the sandbox together with the shared wire and socket implementations.
import { createServer, type Socket } from "node:net";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { RelayWire, relayPacket } from "./wire.ts";
import { RelaySockets } from "./sockets.ts";

export async function startRelayProxy(
  endpoint: string,
  token: string,
  lease: string,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  let wire = new RelayWire(lease);
  const sockets = new RelaySockets((frame) => wire.push(frame));
  let connected = false;
  const abort = new AbortController();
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

      if ((port !== 80 && port !== 443) || buffered.length !== offset + length + 2) {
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

  async function exchange() {
    const response = await request(endpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(wire.packet()),
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(10000)]),
    });

    if (response.status === 409) {
      const update = relayPacket.pick({ lease: true }).safeParse(await response.json());

      if (update.success && update.data.lease !== wire.lease) {
        connected = false;
        sockets.close();
        wire = new RelayWire(update.data.lease);
      }
    }

    if (!response.ok) throw new Error("Desktop network disconnected");
    wire.accept(relayPacket.parse(await response.json()), (frame) => {
      if (frame.type === "ready")
        sockets.sockets.get(frame.id)?.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
      else sockets.receive(frame);
    });
    connected = true;
  }

  const done = (async () => {
    // Ordered batches preserve TCP byte ordering. Never fall back to a direct connection.
    /* oxlint-disable no-await-in-loop */
    let lastSuccess = Date.now();

    while (!abort.signal.aborted) {
      try {
        await exchange();
        lastSuccess = Date.now();
        await delay(100, undefined, { signal: abort.signal });
      } catch {
        connected = false;

        if (Date.now() - lastSuccess > 15000) sockets.close();
        await delay(1000, undefined, { signal: abort.signal }).catch(() => undefined);
      }
    }
    /* oxlint-enable no-await-in-loop */
  })();

  return {
    url: `socks5://127.0.0.1:${address.port}`,
    connected: () => connected,
    close: () => {
      abort.abort();
      sockets.close();

      for (const client of clients) client.destroy();
      server.close();
      void done;
    },
  };
}
