import { z } from "zod";
import {
  RELAY_HOLD_MS,
  RELAY_QUEUE_BATCHES,
  RelayCongested,
  relayFrame,
  type RelayDown,
  type RelayDownAnswer,
  type RelayUp,
  type RelayUpAnswer,
} from "@comp/core/browser-relay";
import { browserRedis } from "./broker.ts";
import { encryptBrowserValue, decryptBrowserValue } from "./cipher.ts";

const desktop = z.object({
  lease: z.string(),
  userId: z.string(),
  workspaceId: z.string(),
  updatedAt: z.number(),
  /** The desktop shows the chat's browser natively; the agent drives it over CDP (ADR 0049). */
  native: z.boolean().optional(),
});

export type DesktopRelay = z.infer<typeof desktop>;

const secret = () => process.env["AGENT_PROXY_SECRET"] ?? "";
const key = (session: string) => `comp:browser:${session}:desktop`;

export async function desktopRelay(session: string) {
  const value = await (await browserRedis()).get(key(session));

  return value ? desktop.parse(JSON.parse(decryptBrowserValue(value, secret()))) : null;
}

/** Records the desktop's lease; `current` is the value the caller already read, if any. */
export async function touchDesktopRelay(
  session: string,
  value: DesktopRelay,
  takeover = false,
  current?: DesktopRelay | null,
) {
  const redis = await browserRedis();
  const stored = current === undefined ? await desktopRelay(session) : current;

  if (stored && (stored.userId !== value.userId || stored.workspaceId !== value.workspaceId))
    throw new Error("This browser belongs to another member");

  if (stored && stored.lease !== value.lease && !takeover && stored.updatedAt > Date.now() - 15000)
    throw new Error("This browser is connected to another desktop");
  // Keep the preference beyond the heartbeat so a disconnect never chooses cloud egress.
  await redis.set(key(session), encryptBrowserValue(JSON.stringify(value), secret()), {
    EX: 86400,
  });
}

export type RelaySide = "desktop" | "sandbox";

const opposite = (side: RelaySide): RelaySide => (side === "desktop" ? "sandbox" : "desktop");

/** The channel a side's uplink publishes on, so the other side's waiting downlink answers. */
export const wakeChannel = (session: string, lease: string, side: RelaySide) =>
  `comp:browser:${session}:relay:${lease}:wake:${side}`;

/** Stored batches per side, shared by every agent replica. */
export interface RelayStore {
  /** Stores one batch from `side`; throws RelayCongested while the other side is behind. */
  up(session: string, side: RelaySide, packet: RelayUp): Promise<RelayUpAnswer>;
  /** The other side's next batch after `ack`, without waiting. */
  down(session: string, side: RelaySide, packet: RelayDown): Promise<RelayDownAnswer>;
  /** Calls `wake` on every publish to `channel` until the returned function is called. */
  subscribe(channel: string, wake: () => void): Promise<() => void>;
  /**
   * Keeps a lease's batches and sequences from expiring while its sockets are open and idle.
   * Over HTTP every downlink hold does this; a quiet WebSocket runs no script.
   */
  keep(session: string, lease: string): Promise<void>;
  /** Whether no batch was ever stored on the lease, from either side. */
  pristine(session: string, lease: string): Promise<boolean>;
  /**
   * Asks the desktop for a new lease: a sandbox started again on one that already carried
   * traffic, and its fresh wire can't continue that lease's sequences.
   */
  rotate(session: string, lease: string): Promise<void>;
  /** Whether the desktop should leave `lease` for a new one. */
  rotating(session: string, lease: string): Promise<boolean>;
}

/**
 * The sandbox's claim on a lease. A fresh wire (`hello`) on a lease that already carried traffic
 * belongs to a restarted worker: it asks the desktop for a new lease and waits for it, refused
 * until the desktop moves (then the usual lease change gives it the new one).
 */
export async function sandboxMayUse(
  store: RelayStore,
  session: string,
  claim: { lease: string; hello?: true | undefined },
) {
  if (!claim.hello || (await store.pristine(session, claim.lease))) return true;

  await store.rotate(session, claim.lease);

  return false;
}

/**
 * The other side's next batch: at once when there is one, else when the other side sends, the
 * hold runs out, or the request is aborted. Subscribing before the second read means a batch
 * stored between the two reads still wakes the wait.
 */
export async function waitForDown(
  store: RelayStore,
  session: string,
  side: RelaySide,
  packet: RelayDown,
  signal: AbortSignal,
  hold = RELAY_HOLD_MS,
): Promise<RelayDownAnswer> {
  const first = await store.down(session, side, packet);

  if (first.frames.length || signal.aborted) return first;

  const { promise: woken, resolve: wake } = Promise.withResolvers<void>();
  const stop = await store.subscribe(wakeChannel(session, packet.lease, opposite(side)), wake);

  try {
    const second = await store.down(session, side, packet);

    if (second.frames.length) return second;

    const timer = setTimeout(wake, hold);
    signal.addEventListener("abort", () => wake(), { once: true });

    try {
      await woken;
    } finally {
      clearTimeout(timer);
    }

    return signal.aborted ? second : await store.down(session, side, packet);
  } finally {
    stop();
  }
}

/**
 * Shares one subscription per channel among the waiters in this process. Subscribe and
 * unsubscribe calls for a channel run in order, so a waiter that arrives while the last one's
 * unsubscribe is in flight subscribes again after it.
 */
export function sharedSubscriptions(subscriber: {
  subscribe(channel: string, listener: () => void): Promise<void>;
  unsubscribe(channel: string): Promise<void>;
}) {
  const waiters = new Map<string, Set<() => void>>();
  const queues = new Map<string, Promise<void>>();

  const inOrder = (channel: string, step: () => Promise<void>) => {
    const next = (queues.get(channel) ?? Promise.resolve()).then(step, step);
    const settled = next.catch(() => undefined);
    queues.set(channel, settled);
    void settled.then(() => {
      if (queues.get(channel) === settled) queues.delete(channel);

      return undefined;
    });

    return next;
  };

  return async (channel: string, wake: () => void) => {
    let set = waiters.get(channel);
    const first = !set;

    if (!set) {
      set = new Set();
      waiters.set(channel, set);
    }

    set.add(wake);
    const members = set;

    const leave = () => {
      if (!members.delete(wake) || members.size || waiters.get(channel) !== members) return;
      waiters.delete(channel);
      void inOrder(channel, () => subscriber.unsubscribe(channel)).catch(() => undefined);
    };

    try {
      await (first
        ? inOrder(channel, () =>
            subscriber.subscribe(channel, () => {
              for (const waiter of waiters.get(channel) ?? []) waiter();
            }),
          )
        : inOrder(channel, async () => undefined));
    } catch (error) {
      leave();
      throw error;
    }

    return leave;
  };
}

// Atomic sequencing and deduplication across Eve replicas. Only encrypted frames enter Redis.
const upScript = `
local side = ARGV[1]
local last = tonumber(redis.call('HGET', KEYS[1], side) or '0')
local seq = tonumber(ARGV[2])
if seq > last then
  if seq ~= last + 1 then return redis.error_reply('relay sequence gap') end
  if redis.call('LLEN', KEYS[2]) >= tonumber(ARGV[5]) then return redis.error_reply('relay congestion') end
  redis.call('RPUSH', KEYS[2], cjson.encode({seq, ARGV[3]}))
  redis.call('HSET', KEYS[1], side, seq)
  last = seq
  redis.call('PUBLISH', ARGV[4], '1')
end
for i = 1,3 do redis.call('EXPIRE', KEYS[i], 30) end
return last
`;

const downScript = `
local ack = tonumber(ARGV[1])
local head = redis.call('LINDEX', KEYS[3], 0)
while head and tonumber(cjson.decode(head)[1]) <= ack do
  redis.call('LPOP', KEYS[3])
  head = redis.call('LINDEX', KEYS[3], 0)
end
for i = 1,3 do redis.call('EXPIRE', KEYS[i], 30) end
return head or ''
`;

const queuedBatch = z.tuple([z.number(), z.string()]);
const frames = z.array(relayFrame);

const relayKeys = (session: string, lease: string, side: RelaySide) => {
  const prefix = `comp:browser:${session}:relay:${lease}`;

  return [`${prefix}:sequences`, `${prefix}:${side}`, `${prefix}:${opposite(side)}`];
};

const rotateKey = (session: string) => `comp:browser:${session}:relay-rotate`;

let subscriptions: ReturnType<typeof sharedSubscriptions> | undefined;

function relaySubscriptions() {
  subscriptions ??= sharedSubscriptions({
    subscribe: async (channel, listener) => {
      await (await relaySubscriber()).subscribe(channel, () => listener());
    },
    unsubscribe: async (channel) => {
      await (await relaySubscriber()).unsubscribe(channel);
    },
  });

  return subscriptions;
}

let subscriber: ReturnType<typeof connectSubscriber> | undefined;

async function connectSubscriber() {
  const client = (await browserRedis()).duplicate();
  client.on("error", () => {});
  await client.connect();

  return client;
}

function relaySubscriber() {
  if (!subscriber) {
    const connecting = connectSubscriber();
    subscriber = connecting;
    // A failed connection is retried by the next waiter.
    connecting.catch(() => {
      if (subscriber === connecting) subscriber = undefined;
    });
  }

  return subscriber;
}

export const redisRelayStore: RelayStore = {
  async up(session, side, packet) {
    const encrypted = encryptBrowserValue(JSON.stringify(packet.frames), secret());

    try {
      const result = await (await browserRedis()).eval(upScript, {
        keys: relayKeys(session, packet.lease, side),
        arguments: [
          side,
          String(packet.seq),
          encrypted,
          wakeChannel(session, packet.lease, side),
          String(RELAY_QUEUE_BATCHES),
        ],
      });

      return { ack: z.number().parse(result) };
    } catch (error) {
      if (error instanceof Error && error.message.includes("relay congestion"))
        throw new RelayCongested("Browser relay is congested");
      throw error;
    }
  },
  async down(session, side, packet) {
    const result = await (await browserRedis()).eval(downScript, {
      keys: relayKeys(session, packet.lease, side),
      arguments: [String(packet.ack)],
    });

    if (!result) return { lease: packet.lease, seq: packet.ack, frames: [] };
    const [seq, payload] = queuedBatch.parse(JSON.parse(String(result)));

    return {
      lease: packet.lease,
      seq,
      frames: frames.parse(JSON.parse(decryptBrowserValue(payload, secret()))),
    };
  },
  subscribe: (channel, wake) => relaySubscriptions()(channel, wake),
  async pristine(session, lease) {
    const sequences = await (await browserRedis()).hGetAll(
      relayKeys(session, lease, "desktop")[0]!,
    );

    return Object.values(sequences).every((value) => Number(value) === 0);
  },
  async rotate(session, lease) {
    await (await browserRedis()).set(rotateKey(session), lease, { EX: 120 });
  },
  async rotating(session, lease) {
    return (await (await browserRedis()).get(rotateKey(session))) === lease;
  },
  async keep(session, lease) {
    const redis = await browserRedis();
    const multi = redis.multi();

    for (const name of relayKeys(session, lease, "desktop")) multi.expire(name, 30);
    await multi.exec();
  },
};
