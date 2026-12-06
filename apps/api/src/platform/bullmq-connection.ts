import { createBunRedisClient } from "bullmq";
import { RedisClient } from "bun";

/** BullMQ's key prefix for every queue of the API (`workflows`, `hub`, `memory-copy`). */
export const BULL_PREFIX = "comp:bull";

/**
 * A Bun Redis connection for BullMQ (`createBunRedisClient`); BullMQ duplicates it for a worker's
 * blocking reads. Every queue of the API opens its connections here.
 */
export const bullConnection = (redisUrl: string) => createBunRedisClient(new RedisClient(redisUrl));
