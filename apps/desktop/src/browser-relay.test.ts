import { expect, test } from "bun:test";
import { createServer, connect } from "node:net";
import { once } from "node:events";
import { relayPacket, RelayWire } from "@crm/core/browser-relay";
import { startBrowserRelay } from "./browser-relay.ts";

const publicTarget = async () => ({ address: "93.184.216.34", family: 4 });

test("desktop transports opaque bytes through a pinned TCP connection and closes on cancellation", async () => {
  const echo = createServer((socket) => socket.pipe(socket));
  echo.listen(0, "127.0.0.1");
  await once(echo, "listening");
  const address = echo.address();

  if (!address || !(address instanceof Object)) throw new Error("Missing fixture port");
  let peer: RelayWire | undefined;
  let opened = false;
  let received = "";
  let connected = 0;
  const abort = new AbortController();
  const id = "a".repeat(32);
  const bytes = Buffer.from([22, 3, 1, 0, 4, 0, 255, 1, 2]);
  const { promise: complete, resolve: finish } = Promise.withResolvers<void>();

  const relay = startBrowserRelay(
    "https://crm.example/relay",
    async (_url, init) => {
      const packet = relayPacket.parse(JSON.parse(String(init.body)));
      peer ??= new RelayWire(packet.lease);
      peer.accept(packet, (frame) => {
        if (frame.type === "ready")
          peer?.push({ type: "data", id, data: bytes.toString("base64") });

        if (frame.type === "data") {
          received += frame.data;
          finish();
        }
      });

      if (!opened) {
        opened = true;
        peer.push({ type: "open", id, host: "example.com", port: 443 });
      }

      return Response.json(peer.packet());
    },
    abort.signal,
    publicTarget,
    () => {
      connected++;

      return connect({ host: "127.0.0.1", port: address.port, allowHalfOpen: true });
    },
  );

  try {
    await relay.ready;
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
  let peer: RelayWire | undefined;
  const { promise: complete, resolve: finish } = Promise.withResolvers<void>();
  let opened = false;
  let dials = 0;

  const relay = startBrowserRelay(
    "https://crm.example/relay",
    async (_url, init) => {
      const packet = relayPacket.parse(JSON.parse(String(init.body)));
      peer ??= new RelayWire(packet.lease);
      peer.accept(packet, (frame) => {
        if (frame.type === "close") finish();
      });

      if (!opened) {
        opened = true;
        peer.push({ type: "open", id: "b".repeat(32), host: "169.254.169.254", port: 80 });
      }

      return Response.json(peer.packet());
    },
    abort.signal,
    undefined,
    () => {
      dials++;
      throw new Error("Must not dial");
    },
  );

  try {
    await relay.ready;
    await complete;
    expect(dials).toBe(0);
  } finally {
    abort.abort();
    await relay.done.catch(() => undefined);
  }
}, 10000);
