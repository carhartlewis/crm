import { expect, test } from "bun:test";
import { RelayWire, relayPacket, relayFrame, type RelayFrame } from "./wire.ts";
import { publicRelayAddress, resolveRelayTarget } from "./target.ts";

const resolve = async () => [{ address: "93.184.216.34", family: 4 }];
const lease = "a".repeat(32);
const id = "b".repeat(32);

test("lost responses retry bytes once and preserve ordering", () => {
  const sender = new RelayWire(lease);
  const receiver = new RelayWire(lease);
  const received: RelayFrame[] = [];
  sender.push({ type: "data", id, data: "YWJj" });
  const first = sender.packet();
  receiver.accept(first, (frame) => received.push(frame));
  receiver.accept(sender.packet(), (frame) => received.push(frame));
  expect(received).toEqual(first.frames);
  sender.push({ type: "end", id });
  expect(sender.packet()).toEqual(first);
  sender.accept(receiver.packet(), () => {});
  receiver.accept(sender.packet(), (frame) => received.push(frame));
  expect(received.map((frame) => frame.type)).toEqual(["data", "end"]);
});

test("rejects gaps, cross-session acknowledgements and unbounded input", () => {
  const wire = new RelayWire(lease);
  expect(() =>
    wire.accept({ lease, seq: 2, ack: 0, frames: [{ type: "end", id }] }, () => {}),
  ).toThrow();
  expect(() => wire.accept({ lease: id, seq: 0, ack: 0, frames: [] }, () => {})).toThrow();
  expect(
    relayPacket.safeParse({
      lease,
      seq: 1,
      ack: 0,
      frames: [{ type: "open", id, host: "example.com", port: 65536 }],
    }).success,
  ).toBe(false);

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
