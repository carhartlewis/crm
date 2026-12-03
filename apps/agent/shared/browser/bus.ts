import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import type {
  CommandResult,
  ViewerMessage,
  ViewerUpdate,
  WorkerUpdate,
} from "@comp/core/browser-stream";
import { browserRedis } from "./broker.ts";

/*
 * Messages between a browser's worker socket and its panes' sockets (ADR 0047). They usually land
 * on different agent instances, so messages go through Redis pub/sub: encrypted, never stored.
 * One byte says what a message is: a frame (binary) or JSON.
 */

/** Publishes and subscribes to one session's channels. Tests use the memory bus. */
export interface BrowserBus {
  publish(channel: string, message: Uint8Array): Promise<void>;
  /** Calls `listener` with each message on `channel` until the returned function is called. */
  subscribe(channel: string, listener: (message: Uint8Array) => void): Promise<() => void>;
}

export const toWorker = (session: string) => `comp:browser:${session}:to-worker`;

export const toViewers = (session: string) => `comp:browser:${session}:to-viewers`;

export const commandResultChannel = (session: string, id: string) =>
  `comp:browser:${session}:result:${id}`;

/** The bus message that tells a worker socket a command was queued. */
export const COMMAND_WAKE = { t: "wake" } as const;

const wake = z.object({ t: z.literal(COMMAND_WAKE.t) });

/** What travels on the bus as JSON. */
type BusJson = WorkerUpdate | ViewerUpdate | ViewerMessage | CommandResult | typeof COMMAND_WAKE;

const JSON_KIND = 0;
const FRAME_KIND = 1;

/** A JSON message for the bus. */
export function jsonMessage(value: BusJson) {
  const text = new TextEncoder().encode(JSON.stringify(value));
  const bytes = new Uint8Array(text.length + 1);
  bytes[0] = JSON_KIND;
  bytes.set(text, 1);

  return bytes;
}

/** A frame (already encoded with `encodeFrame`) for the bus. */
export function frameMessage(frame: Uint8Array) {
  const bytes = new Uint8Array(frame.length + 1);
  bytes[0] = FRAME_KIND;
  bytes.set(frame, 1);

  return bytes;
}

/** What a bus message holds: a command wake, JSON to check against a schema, or a frame. */
export function readMessage(
  bytes: Uint8Array,
):
  | { kind: "wake" }
  | { kind: "json"; value: unknown }
  | { kind: "frame"; frame: Uint8Array }
  | null {
  if (bytes[0] === FRAME_KIND) return { kind: "frame", frame: bytes.subarray(1) };

  if (bytes[0] !== JSON_KIND) return null;

  try {
    const value = JSON.parse(new TextDecoder().decode(bytes.subarray(1)));

    return wake.safeParse(value).success ? { kind: "wake" } : { kind: "json", value };
  } catch {
    return null;
  }
}

/** One subscription per channel in this process, fanned out to its listeners. */
export function fanOut(subscriber: {
  subscribe(channel: string, deliver: (message: Uint8Array) => void): Promise<void>;
  unsubscribe(channel: string): Promise<void>;
}) {
  const listeners = new Map<string, Set<(message: Uint8Array) => void>>();
  const queues = new Map<string, Promise<void>>();

  // Subscribe and unsubscribe calls for one channel run in order.
  const inOrder = (channel: string, step: () => Promise<void>) => {
    const next = (queues.get(channel) ?? Promise.resolve()).then(step, step);
    queues.set(
      channel,
      next.catch(() => undefined),
    );

    return next;
  };

  return async (channel: string, listener: (message: Uint8Array) => void) => {
    let set = listeners.get(channel);
    const first = !set;

    if (!set) {
      set = new Set();
      listeners.set(channel, set);
    }

    set.add(listener);
    const members = set;

    const leave = () => {
      if (!members.delete(listener) || members.size || listeners.get(channel) !== members) return;
      listeners.delete(channel);
      void inOrder(channel, () => subscriber.unsubscribe(channel)).catch(() => undefined);
    };

    try {
      await inOrder(
        channel,
        first
          ? () =>
              subscriber.subscribe(channel, (message) => {
                for (const each of listeners.get(channel) ?? []) each(message);
              })
          : async () => undefined,
      );
    } catch (error) {
      leave();
      throw error;
    }

    return leave;
  };
}

/** Messages in memory, for tests; delivered on a later tick, as from Redis. */
export function createMemoryBus(): BrowserBus & { channels: () => string[] } {
  const subscribe = fanOut({
    subscribe: async (channel, deliver) => {
      handlers.set(channel, deliver);
    },
    unsubscribe: async (channel) => {
      handlers.delete(channel);
    },
  });

  const handlers = new Map<string, (message: Uint8Array) => void>();

  return {
    async publish(channel, message) {
      const copy = message.slice();
      setTimeout(() => handlers.get(channel)?.(copy));
    },
    subscribe,
    channels: () => [...handlers.keys()],
  };
}

function key() {
  const secret = process.env["AGENT_PROXY_SECRET"] ?? "";

  if (secret.length < 32)
    throw new Error("Browser sessions require a secret of at least 32 characters");

  return createHash("sha256").update(secret).digest();
}

/** AES-256-GCM over bytes: nonce, tag, ciphertext. */
export function sealBytes(bytes: Uint8Array) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), nonce);
  const sealed = Buffer.concat([cipher.update(bytes), cipher.final()]);

  return Buffer.concat([nonce, cipher.getAuthTag(), sealed]);
}

export function openBytes(bytes: Uint8Array) {
  const decipher = createDecipheriv("aes-256-gcm", key(), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));

  return new Uint8Array(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]));
}

let subscriber: ReturnType<typeof connectSubscriber> | undefined;

async function connectSubscriber() {
  const client = (await browserRedis()).duplicate();
  client.on("error", () => {});
  await client.connect();

  return client;
}

function busSubscriber() {
  if (!subscriber) {
    const connecting = connectSubscriber();
    subscriber = connecting;
    // A failed connection is retried by the next subscriber.
    connecting.catch(() => {
      if (subscriber === connecting) subscriber = undefined;
    });
  }

  return subscriber;
}

const redisSubscribe = fanOut({
  subscribe: async (channel, deliver) => {
    await (await busSubscriber()).subscribe(
      channel,
      (message: Buffer) => {
        try {
          deliver(openBytes(message));
        } catch {
          // A message that doesn't open isn't ours.
        }
      },
      true,
    );
  },
  unsubscribe: async (channel) => {
    await (await busSubscriber()).unsubscribe(channel);
  },
});

export const redisBus: BrowserBus = {
  async publish(channel, message) {
    await (await browserRedis()).publish(channel, sealBytes(message));
  },
  subscribe: redisSubscribe,
};
