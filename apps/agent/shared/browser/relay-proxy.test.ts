import { expect, test } from "bun:test";
import { connect, type Socket } from "node:net";
import { once } from "node:events";
import { RelayWire, relayPacket } from "@crm/core/browser-relay";
import { startRelayProxy } from "./relay-proxy.ts";

function read(socket: Socket) {
  return new Promise<Buffer>((resolve) => socket.once("data", resolve));
}

test("sandbox SOCKS proxy tunnels bytes, accepts a new desktop lease, and closes clients", async () => {
  const lease = "a".repeat(32);
  let peer = new RelayWire(lease);
  let opens = 0;

  const proxy = await startRelayProxy(
    "https://agent.example/relay",
    "scoped-token",
    lease,
    async (_url, init) => {
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer scoped-token");
      const packet = relayPacket.parse(JSON.parse(String(init.body)));

      if (packet.lease !== peer.lease) return Response.json({ lease: peer.lease }, { status: 409 });
      peer.accept(packet, (frame) => {
        if (frame.type === "open") {
          expect(frame.host).toBe("example.com");
          expect(frame.port).toBe(8443);
          opens++;
          peer.push({ type: "ready", id: frame.id });
        } else if (frame.type === "data") peer.push(frame);
      });

      return Response.json(peer.packet());
    },
  );

  const clients: Socket[] = [];

  async function handshake() {
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    const socket = connect({ host: "127.0.0.1", port: Number(new URL(proxy.url).port) });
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

  try {
    const first = await handshake();
    const echoed = read(first);
    first.write(Buffer.from([0, 1, 255, 22, 3, 1]));
    expect(await echoed).toEqual(Buffer.from([0, 1, 255, 22, 3, 1]));
    const closed = once(first, "close");
    peer = new RelayWire("b".repeat(32));
    await closed;
    await new Promise<void>((resolve) => setTimeout(resolve, 1100));
    const second = await handshake();
    expect(opens).toBe(2);
    const finalClose = once(second, "close");
    proxy.close();
    await finalClose;
  } finally {
    proxy.close();

    for (const client of clients) client.destroy();
  }
}, 10000);
