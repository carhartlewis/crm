import { RedisClient } from "bun";
import { Effect, Redacted } from "effect";
import { AppConfig } from "../../../config.ts";
import { storeCall } from "../../../platform/failures.ts";
import type { WorkflowSlotsService } from "./slots.ts";

/** The Redis adapter of `WorkflowSlots`: one Lua script per acquire, so it is atomic. */

type Redis = Pick<RedisClient, "send">;

// KEYS: one workflow's slots. ARGV: member, now, lease end, limit. Frees lapsed slots, then renews
// the member's slot or takes a free one. One key, so it is atomic and cluster-safe.
const ACQUIRE = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[2])
if redis.call('ZSCORE', KEYS[1], ARGV[1]) or redis.call('ZCARD', KEYS[1]) < tonumber(ARGV[4]) then
  redis.call('ZADD', KEYS[1], ARGV[3], ARGV[1])
  local last = redis.call('ZRANGE', KEYS[1], -1, -1, 'WITHSCORES')
  redis.call('PEXPIREAT', KEYS[1], last[2])
  return 1
end
return 0`;

export function redisSlots(redis: Redis, prefix = "comp"): WorkflowSlotsService {
  const key = (workspaceId: string, workflowId: string) =>
    `${prefix}:workflow:slots:${workspaceId}:${workflowId}`;

  return {
    acquire: (workspaceId, workflowId, member, at, leaseUntil, limit) =>
      storeCall("workflows.slots.acquire", async () => {
        const taken: number = await redis.send("EVAL", [
          ACQUIRE,
          "1",
          key(workspaceId, workflowId),
          member,
          String(at),
          String(leaseUntil),
          String(limit),
        ]);

        return taken === 1;
      }),
    release: (workspaceId, workflowId, member) =>
      storeCall("workflows.slots.release", async () => {
        await redis.send("ZREM", [key(workspaceId, workflowId), member]);
      }),
  };
}

/** The slots on a Redis connection of their own, closed with the calling layer's scope. */
export const makeRedisSlots = Effect.gen(function* () {
  const { redisUrl } = yield* AppConfig;

  const redis = yield* Effect.acquireRelease(
    Effect.sync(() => new RedisClient(Redacted.value(redisUrl))),
    (client) => Effect.sync(() => client.close()),
  );

  return redisSlots(redis);
});
