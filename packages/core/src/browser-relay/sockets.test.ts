import { expect, test } from "bun:test";
import { connect, createServer, type Socket } from "node:net";
import { once } from "node:events";
import { RelaySockets, memoryStreams, readLines } from "./sockets.ts";
import { RELAY_HIGH_WATER, RelayWire } from "./wire.ts";

test("a socket stops reading while the backlog is deep and reads again once it drains", async () => {
  const { promise: accepted, resolve: accept } = Promise.withResolvers<Socket>();
  const server = createServer(accept);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();

  if (!address || !(address instanceof Object)) throw new Error("Missing fixture port");
  const wire = new RelayWire("a".repeat(32));

  const sockets = new RelaySockets(
    (frame) => wire.push(frame),
    () => wire.backlog,
  );

  const client = connect({ host: "127.0.0.1", port: address.port });
  await once(client, "connect");
  sockets.add("b".repeat(32), client);
  const remote = await accepted;

  try {
    // More than the high-water mark of 16 KB frames arrives at once.
    remote.write(Buffer.alloc((RELAY_HIGH_WATER + 64) * 16384, 1));
    await Bun.sleep(200);
    expect(client.isPaused()).toBe(true);
    const paused = wire.backlog;
    expect(paused).toBeGreaterThanOrEqual(RELAY_HIGH_WATER);

    // The uplink sends batches until the backlog is low, then the socket reads again.
    while (wire.backlog > 16) {
      const batch = wire.up()!;
      wire.acknowledge({ ack: batch.seq });
    }

    sockets.drain();
    expect(client.isPaused()).toBe(false);
  } finally {
    sockets.close();
    remote.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("memory streams carry lines both ways, split however the bytes arrive", async () => {
  const [left, right] = memoryStreams();
  const lines: string[] = [];
  readLines(right, (line) => lines.push(line));

  left.write('{"id":1,"method":"A"}\n{"id":2,');
  left.write('"method":"B"}\n');
  await Bun.sleep(5);

  expect(lines).toEqual(['{"id":1,"method":"A"}', '{"id":2,"method":"B"}']);
});
