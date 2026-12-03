import type { RedisClient } from "bun";

/**
 * Workspace slots for workflows (spec 5.1 step 2). Each workflow of a workspace has its own set:
 * `comp:workflow:slots:<workspace>:<workflow>`, a sorted set of executions scored by when their
 * lease ends. An execution is a run (`<runId>`) or one item of an `each` step
 * (`<runId>:<nodeKey>:<index>`). The limit is `workflow.concurrency`, so a big fill never starves
 * research, which has its own sets. Moved from the research queue's slots (ADR 0030, 0031).
 */
export interface WorkflowSlots {
  /**
   * Takes a slot until `leaseUntil`, freeing lapsed slots first. True when the execution now holds
   * one, including a slot it already held (its lease is renewed).
   */
  acquire(
    workspaceId: string,
    workflowId: string,
    member: string,
    at: number,
    leaseUntil: number,
    limit: number,
  ): Promise<boolean>;
  release(workspaceId: string, workflowId: string, member: string): Promise<void>;
}

/** The slot of a run's own work. */
export const runMember = (runId: string) => runId;

/** The slot of one item of an `each` step. */
export const itemMember = (runId: string, nodeKey: string, index: number) =>
  `${runId}:${nodeKey}:${index}`;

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

export function createRedisSlots(redis: Redis, prefix = "comp"): WorkflowSlots {
  const key = (workspaceId: string, workflowId: string) =>
    `${prefix}:workflow:slots:${workspaceId}:${workflowId}`;

  return {
    acquire: async (workspaceId, workflowId, member, at, leaseUntil, limit) => {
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
    },
    release: async (workspaceId, workflowId, member) => {
      await redis.send("ZREM", [key(workspaceId, workflowId), member]);
    },
  };
}

/** In-process slots with the Redis slots' rules, for tests. */
export function createMemorySlots() {
  const held = new Map<string, Map<string, number>>();

  const lane = (workspaceId: string, workflowId: string) => {
    const key = `${workspaceId}:${workflowId}`;
    const slots = held.get(key) ?? new Map<string, number>();

    held.set(key, slots);

    return slots;
  };

  const slots: WorkflowSlots & {
    holding(workspaceId: string, workflowId: string): readonly string[];
  } = {
    acquire: async (workspaceId, workflowId, member, at, leaseUntil, limit) => {
      const taken = lane(workspaceId, workflowId);

      for (const [id, until] of taken) if (until <= at) taken.delete(id);

      if (!taken.has(member) && taken.size >= limit) return false;

      taken.set(member, leaseUntil);

      return true;
    },
    release: async (workspaceId, workflowId, member) => {
      lane(workspaceId, workflowId).delete(member);
    },
    holding: (workspaceId, workflowId) => [...lane(workspaceId, workflowId).keys()],
  };

  return slots;
}
