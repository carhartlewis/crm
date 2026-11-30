import { z } from "zod";
import { relayPacket, type RelayPacket } from "@crm/core/browser-relay";
import { browserRedis } from "./broker.ts";
import { encryptBrowserValue, decryptBrowserValue } from "./cipher.ts";

const desktop = z.object({
  lease: z.string(),
  userId: z.string(),
  workspaceId: z.string(),
  updatedAt: z.number(),
});

const secret = () => process.env["AGENT_PROXY_SECRET"] ?? "";
const key = (session: string) => `crm:browser:${session}:desktop`;

export async function desktopRelay(session: string) {
  const value = await (await browserRedis()).get(key(session));

  return value ? desktop.parse(JSON.parse(decryptBrowserValue(value, secret()))) : null;
}

export async function touchDesktopRelay(session: string, value: z.infer<typeof desktop>) {
  const redis = await browserRedis();
  const current = await desktopRelay(session);

  if (current && (current.userId !== value.userId || current.workspaceId !== value.workspaceId))
    throw new Error("This browser belongs to another member");

  if (current && current.lease !== value.lease && current.updatedAt > Date.now() - 15000)
    throw new Error("This browser is connected to another desktop");
  // Keep the preference beyond the heartbeat so a disconnect never chooses cloud egress.
  await redis.set(key(session), encryptBrowserValue(JSON.stringify(value), secret()), {
    EX: 86400,
  });
}

// Atomic acknowledgement and deduplication across Eve replicas. Only encrypted frames enter Redis.
const exchangeScript = `
local side = ARGV[1]
local last = tonumber(redis.call('HGET', KEYS[1], side) or '0')
local seq = tonumber(ARGV[2])
local ack = tonumber(ARGV[3])
if seq > last then
  if seq ~= last + 1 then return redis.error_reply('relay sequence gap') end
  if redis.call('LLEN', KEYS[2]) >= 8 then return redis.error_reply('relay congestion') end
  redis.call('RPUSH', KEYS[2], cjson.encode({seq, ARGV[4]}))
  redis.call('HSET', KEYS[1], side, seq)
  last = seq
end
local head = redis.call('LINDEX', KEYS[3], 0)
if head and tonumber(cjson.decode(head)[1]) <= ack then
  redis.call('LPOP', KEYS[3])
  head = redis.call('LINDEX', KEYS[3], 0)
end
for i = 1,3 do redis.call('EXPIRE', KEYS[i], 30) end
return cjson.encode({last, head or ''})
`;

const exchangeResult = z.tuple([z.number(), z.string()]);
const queuedBatch = z.tuple([z.number(), z.string()]);

export async function exchangeRelay(
  session: string,
  side: "desktop" | "sandbox",
  packet: RelayPacket,
) {
  const prefix = `crm:browser:${session}:relay:${packet.lease}`;
  const opposite = side === "desktop" ? "sandbox" : "desktop";
  const encrypted = encryptBrowserValue(JSON.stringify(packet), secret());

  const result = await (await browserRedis()).eval(exchangeScript, {
    keys: [`${prefix}:sequences`, `${prefix}:${side}`, `${prefix}:${opposite}`],
    arguments: [side, String(packet.seq), String(packet.ack), encrypted],
  });

  const [ack, head] = exchangeResult.parse(JSON.parse(String(result)));

  if (!head) return { lease: packet.lease, seq: packet.ack, ack, frames: [] };
  const [, payload] = queuedBatch.parse(JSON.parse(head));
  const outgoing = relayPacket.parse(JSON.parse(decryptBrowserValue(payload, secret())));

  return { ...outgoing, ack };
}
