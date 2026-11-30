import { expect, test } from "bun:test";
import {
  RELAY_BATCH_FRAMES,
  RELAY_BODY_BYTES,
  RELAY_FRAME_BYTES,
  RelayWire,
  relayFrame,
  relayUp,
  type RelayFrame,
} from "./wire.ts";
import { publicRelayAddress, resolveRelayTarget } from "./target.ts";

const resolve = async () => [{ address: "93.184.216.34", family: 4 }];
const lease = "a".repeat(32);
const id = "b".repeat(32);

test("a lost uplink answer resends the same batch, and the downlink keeps order", () => {
  const sender = new RelayWire(lease);
  const receiver = new RelayWire(lease);
  const received: RelayFrame[] = [];
  sender.push({ type: "data", id, data: "YWJj" });
  const first = sender.up()!;
  // The answer was lost: the retry is the same seq and frames, and later frames wait.
  sender.push({ type: "end", id });
  expect(sender.up()).toEqual(first);
  sender.acknowledge({ ack: first.seq });
  const second = sender.up()!;
  expect(second.seq).toBe(first.seq + 1);

  for (const batch of [first, first, second])
    receiver.accept({ lease, seq: batch.seq, frames: batch.frames }, (frame) =>
      received.push(frame),
    );

  expect(received.map((frame) => frame.type)).toEqual(["data", "end"]);
  expect(receiver.down().ack).toBe(second.seq);
});

test("an idle wire has nothing to send and wakes when a frame is pushed", async () => {
  const wire = new RelayWire(lease);
  expect(wire.up()).toBeUndefined();
  let woke = false;
  const waiting = wire.sendable().then(() => (woke = true));
  await Promise.resolve();
  expect(woke).toBe(false);
  wire.push({ type: "end", id });
  await waiting;
  expect(wire.up()?.frames).toEqual([{ type: "end", id }]);
});

test("batches hold at most RELAY_BATCH_FRAMES frames", () => {
  const wire = new RelayWire(lease);

  for (let index = 0; index < RELAY_BATCH_FRAMES + 1; index++) wire.push({ type: "end", id });
  expect(wire.up()?.frames).toHaveLength(RELAY_BATCH_FRAMES);
});

test("rejects gaps, cross-session answers and unbounded input", () => {
  const wire = new RelayWire(lease);
  expect(() => wire.accept({ lease, seq: 2, frames: [{ type: "end", id }] }, () => {})).toThrow();
  expect(() => wire.accept({ lease: id, seq: 0, frames: [] }, () => {})).toThrow();
  expect(() => wire.acknowledge({ ack: 1 })).toThrow();
  expect(
    relayUp.safeParse({
      lease,
      seq: 1,
      frames: [{ type: "open", id, host: "example.com", port: 65536 }],
    }).success,
  ).toBe(false);
  expect(relayUp.safeParse({ lease, seq: 1, frames: [] }).success).toBe(false);

  for (let index = 0; index < 256; index++) wire.push({ type: "end", id });
  expect(() => wire.push({ type: "end", id })).toThrow();
});

test("device egress rejects local, metadata, mapped IPv6, multicast and reserved addresses", () => {
  for (const address of [
    "127.0.0.1",
    "0.0.0.0",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.100.100.200",
    "224.0.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "fc00::1",
    "fe80::1",
    "2002:7f00::1",
    "2001:db8::1",
  ])
    expect(publicRelayAddress(address)).toBe(false);
  expect(publicRelayAddress("93.184.216.34")).toBe(true);
  expect(publicRelayAddress("2606:4700:4700::1111")).toBe(true);
});

test("pins public DNS answers and rejects a mixed public/private response", async () => {
  expect(await resolveRelayTarget("example.com", resolve)).toEqual({
    address: "93.184.216.34",
    family: 4,
  });
  expect(
    resolveRelayTarget("example.com", async () => [
      ...(await resolve()),
      { address: "127.0.0.1", family: 4 },
    ]),
  ).rejects.toThrow();
  expect(resolveRelayTarget("localhost")).rejects.toThrow();
});

test("public relay supports nonstandard web ports and rejects invalid ports", () => {
  const frame = { type: "open", id, host: "example.com" };

  for (const port of [80, 443, 8080, 8443, 65535])
    expect(relayFrame.safeParse({ ...frame, port }).success).toBe(true);

  for (const port of [0, -1, 65536, 1.5])
    expect(relayFrame.safeParse({ ...frame, port }).success).toBe(false);
});

test("a connection says hello until its first answer, so a restarted desktop takes over", () => {
  const desktop = new RelayWire(lease);

  expect(desktop.down().hello).toBe(true);
  desktop.push({ type: "end", id });
  expect(desktop.up()?.hello).toBe(true);
  desktop.accept({ lease, seq: 0, frames: [] }, () => {});
  expect(desktop.down().hello).toBeUndefined();
  expect(desktop.up()?.hello).toBeUndefined();
});

test("a full batch of full data frames fits the agent's body limit", () => {
  const data = Buffer.alloc(RELAY_FRAME_BYTES, 255).toString("base64");

  const frames = Array.from({ length: RELAY_BATCH_FRAMES }, () => ({
    type: "data" as const,
    id,
    data,
  }));

  const body = JSON.stringify({ lease, seq: 1, frames, hello: true });
  expect(relayUp.safeParse(JSON.parse(body)).success).toBe(true);
  expect(Buffer.byteLength(body)).toBeLessThanOrEqual(RELAY_BODY_BYTES);
});
