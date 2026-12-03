import { z } from "zod";

/*
 * The relay carries opaque TCP bytes between the sandbox's SOCKS proxy and the desktop. Each side
 * sends batches up (stored at once, acknowledged) and receives the other side's batches down.
 * Over a WebSocket the agent pushes each batch as it's stored; over HTTP, the fallback, a
 * long-poll downlink answers as soon as the other side sends, or empty after RELAY_HOLD_MS.
 * Both ends and the agent read the limits from here. This file is copied into the sandbox, so it
 * imports nothing but zod.
 */

/** Frames per batch. */
export const RELAY_BATCH_FRAMES = 32;

/** Batches the agent queues per side before it refuses an uplink as congested. */
export const RELAY_QUEUE_BATCHES = 8;

/** Raw bytes per data frame (base64 in the frame). */
export const RELAY_FRAME_BYTES = 16384;

/** The longest a downlink waits for the other side before it answers with no frames. */
export const RELAY_HOLD_MS = 20000;

/** Client request timeout, over the hold. */
export const RELAY_REQUEST_TIMEOUT_MS = 30000;

/** The largest relay request body the agent reads. */
export const RELAY_BODY_BYTES = RELAY_BATCH_FRAMES * (Math.ceil(RELAY_FRAME_BYTES / 3) * 4 + 128);

/** Unwritten bytes a socket may hold (two batches) before it's closed as stuck. */
export const RELAY_SOCKET_BUFFER_BYTES = 2 * RELAY_BATCH_FRAMES * RELAY_FRAME_BYTES;

/** Queued frames at which a socket stops reading until the uplink catches up. */
export const RELAY_HIGH_WATER = 128;

/** Queued frames at which paused sockets read again. */
export const RELAY_LOW_WATER = 32;

/**
 * The host a sandbox worker asks the relay for to reach the desktop's native browser over CDP
 * (ADR 0049). The desktop never resolves it: it opens an in-memory stream to its CDP relay.
 */
export const NATIVE_CDP_HOST = "native-cdp.comp.invalid";

/** The port that goes with NATIVE_CDP_HOST. */
export const NATIVE_CDP_PORT = 9222;

/**
 * NATIVE_CDP_HOST's other port: the worker's control lines (`{"owner":"user"}`), so main refuses
 * the agent's input while the person has the browser, whether or not a pane is open.
 */
export const NATIVE_CONTROL_PORT = 9223;

/** A control line on NATIVE_CONTROL_PORT. */
export const nativeControl = z.object({ owner: z.enum(["user", "agent"]) });

/** A side that hasn't reached the agent for this long is gone. */
export const RELAY_STALE_MS = 15000;

/** The agent sends an empty downlink this often on an idle socket, so either end sees a dead one. */
export const RELAY_KEEPALIVE_MS = 15000;

/** A socket that hears nothing for this long is closed and opened again. */
export const RELAY_SILENCE_MS = 45000;

/** After a WebSocket fails to open twice in a row, the link uses HTTP for this long. */
export const RELAY_POLL_FALLBACK_MS = 5 * 60_000;

const id = z.string().regex(/^[a-f0-9]{32}$/);

export const relayFrame = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("open"),
    id,
    host: z.string().min(1).max(253),
    port: z.number().int().min(1).max(65535),
  }),
  z.object({ type: z.literal("ready"), id }),
  z.object({
    type: z.literal("data"),
    id,
    data: z
      .string()
      .max(Math.ceil(RELAY_FRAME_BYTES / 3) * 4)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  }),
  z.object({ type: z.literal("end"), id }),
  z.object({ type: z.literal("close"), id }),
]);

export type RelayFrame = z.infer<typeof relayFrame>;

/** Sent until the first answer: a new connection, such as a restarted desktop, takes over. */
const hello = z.literal(true).optional();

/** One batch from this side. A retry repeats the same seq and frames. */
export const relayUp = z.object({
  lease: id,
  seq: z.number().int().positive(),
  frames: z.array(relayFrame).min(1).max(RELAY_BATCH_FRAMES),
  hello,
});

export type RelayUp = z.infer<typeof relayUp>;

/** The highest seq the agent has stored from this side. */
export const relayUpAnswer = z.object({ ack: z.number().int().nonnegative() });

export type RelayUpAnswer = z.infer<typeof relayUpAnswer>;

/**
 * Asks for the other side's next batch; `ack` is the last seq this side received. `native` (the
 * desktop) says it can show the browser natively, so the agent drives it over CDP (ADR 0049).
 */
export const relayDown = z.object({
  lease: id,
  ack: z.number().int().nonnegative(),
  hello,
  native: z.literal(true).optional(),
});

export type RelayDown = z.infer<typeof relayDown>;

/**
 * The other side's next batch, or no frames when the hold ran out. `browser` (desktop only) says
 * whether the session's browser is running. `rotate` (desktop only) asks for a new lease: the
 * sandbox started again, and its fresh wire can't continue this lease's sequences.
 */
export const relayDownAnswer = z.object({
  lease: id,
  seq: z.number().int().nonnegative(),
  frames: z.array(relayFrame).max(RELAY_BATCH_FRAMES),
  browser: z.boolean().optional(),
  rotate: z.boolean().optional(),
});

export type RelayDownAnswer = z.infer<typeof relayDownAnswer>;

/** Thrown for an uplink the agent refused because the other side hasn't caught up. */
export class RelayCongested extends Error {}

/**
 * One unacknowledged batch per direction. Retrying an HTTP exchange never repeats bytes: the
 * uplink resends the same seq until it's acknowledged, and the downlink ignores a batch it has.
 */
export class RelayWire {
  private queued: RelayFrame[] = [];
  private pending: RelayFrame[] = [];
  private sent = 0;
  private received = 0;
  private greeted = false;
  private waiting: (() => void) | undefined;
  constructor(
    readonly lease: string,
    /** This end can show the browser natively (the desktop app, ADR 0049). */
    private readonly native = false,
  ) {}
  push(frame: RelayFrame) {
    if (this.queued.length >= 256) throw new Error("Browser relay is congested");
    this.queued.push(frame);
    this.wake();
  }
  /** Frames waiting for an uplink batch. */
  get backlog() {
    return this.queued.length;
  }
  /** The batch to send: the unacknowledged one again, else the next queued; none when idle. */
  up(): RelayUp | undefined {
    if (!this.pending.length && this.queued.length) {
      this.pending = this.queued.splice(0, RELAY_BATCH_FRAMES);
      this.sent++;
    }

    if (!this.pending.length) return undefined;

    return { lease: this.lease, seq: this.sent, frames: this.pending, ...this.hello() };
  }
  acknowledge(answer: RelayUpAnswer) {
    if (answer.ack > this.sent) throw new Error("Invalid relay acknowledgement");
    this.greeted = true;

    if (answer.ack === this.sent) this.pending = [];
  }
  down(): RelayDown {
    const down: RelayDown = { lease: this.lease, ack: this.received, ...this.hello() };

    if (this.native) down.native = true;

    return down;
  }
  accept(answer: RelayDownAnswer, receive: (frame: RelayFrame) => void) {
    if (answer.lease !== this.lease) throw new Error("Invalid relay lease");
    this.greeted = true;

    if (answer.seq <= this.received) return;

    if (answer.seq !== this.received + 1 || !answer.frames.length)
      throw new Error("Missing relay data");

    for (const frame of answer.frames) receive(frame);
    this.received = answer.seq;
  }
  /** Resolves when there is a batch to send, or when `close` is called. */
  sendable(): Promise<void> {
    if (this.pending.length || this.queued.length) return Promise.resolve();

    return new Promise((resolve) => {
      const previous = this.waiting;
      this.waiting = () => {
        previous?.();
        resolve();
      };
    });
  }
  close() {
    this.wake();
  }
  private wake() {
    const waiting = this.waiting;
    this.waiting = undefined;
    waiting?.();
  }
  private hello(): { hello?: true } {
    return this.greeted ? {} : { hello: true };
  }
}

/** What a relay end sends on a WebSocket: a batch (`up`), or its downlink acknowledgement. */
export const relayClientMessage = z.discriminatedUnion("t", [
  relayUp.extend({ t: z.literal("up") }),
  relayDown.extend({ t: z.literal("down") }),
]);

export type RelayClientMessage = z.infer<typeof relayClientMessage>;

/**
 * What the agent sends on a WebSocket: an uplink's acknowledgement, a refused uplink to send again
 * shortly, the other side's next batch (empty as a keepalive), or the desktop's new lease.
 */
export const relayServerMessage = z.discriminatedUnion("t", [
  relayUpAnswer.extend({ t: z.literal("ack") }),
  z.object({ t: z.literal("congested"), seq: z.number().int().positive() }),
  relayDownAnswer.extend({ t: z.literal("down") }),
  z.object({ t: z.literal("lease"), lease: id }),
]);

export type RelayServerMessage = z.infer<typeof relayServerMessage>;

/** WebSocket close codes the relay uses. A refused end stops; the others reconnect. */
export const RELAY_CLOSE = {
  /** Not signed in, or the browser's token is wrong. */
  unauthorized: 4401,
  /** The chat or its browser is gone. */
  gone: 4404,
  /** Another desktop holds the lease, or the desktop isn't connected. */
  conflict: 4409,
  /** A connection's time is up: get a new ticket and connect again. */
  renew: 4000,
  /** Nothing arrived for RELAY_SILENCE_MS. */
  silent: 4001,
} as const;

/** The API's answer to `POST …/relay/ticket`: a single-use ticket for the desktop's socket. */
export const relayTicket = z.object({ ticket: z.string().min(1).max(200) });
