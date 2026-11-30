import { z } from "zod";

const id = z.string().regex(/^[a-f0-9]{32}$/);

export const relayFrame = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("open"),
    id,
    host: z.string().min(1).max(253),
    port: z.union([z.literal(80), z.literal(443)]),
  }),
  z.object({ type: z.literal("ready"), id }),
  z.object({
    type: z.literal("data"),
    id,
    data: z
      .string()
      .max(21848)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  }),
  z.object({ type: z.literal("end"), id }),
  z.object({ type: z.literal("close"), id }),
]);

export type RelayFrame = z.infer<typeof relayFrame>;

export const relayPacket = z.object({
  lease: id,
  seq: z.number().int().nonnegative(),
  ack: z.number().int().nonnegative(),
  frames: z.array(relayFrame).max(8),
});

export type RelayPacket = z.infer<typeof relayPacket>;

/** One unacknowledged batch per direction. Retrying an HTTP exchange never repeats bytes. */
export class RelayWire {
  private queued: RelayFrame[] = [];
  private pending: RelayFrame[] = [];
  private sent = 0;
  private received = 0;
  constructor(readonly lease: string) {}
  push(frame: RelayFrame) {
    if (this.queued.length >= 256) throw new Error("Browser relay is congested");
    this.queued.push(frame);
  }
  packet(): RelayPacket {
    if (!this.pending.length && this.queued.length) {
      this.pending = this.queued.splice(0, 8);
      this.sent++;
    }

    return { lease: this.lease, seq: this.sent, ack: this.received, frames: this.pending };
  }
  accept(packet: RelayPacket, receive: (frame: RelayFrame) => void) {
    if (packet.lease !== this.lease || packet.ack > this.sent)
      throw new Error("Invalid relay acknowledgement");

    if (packet.ack === this.sent) this.pending = [];

    if (packet.seq <= this.received) return;

    if (packet.seq !== this.received + 1 || !packet.frames.length)
      throw new Error("Missing relay data");

    for (const frame of packet.frames) receive(frame);
    this.received = packet.seq;
  }
}
