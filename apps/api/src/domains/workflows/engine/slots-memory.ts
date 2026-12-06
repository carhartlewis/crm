import { Effect } from "effect";
import type { WorkflowSlotsService } from "./slots.ts";

/** In-process slots with the Redis slots' rules, for tests. */
export function memorySlots() {
  const held = new Map<string, Map<string, number>>();

  const lane = (workspaceId: string, workflowId: string) => {
    const key = `${workspaceId}:${workflowId}`;
    const slots = held.get(key) ?? new Map<string, number>();

    held.set(key, slots);

    return slots;
  };

  const slots: WorkflowSlotsService = {
    acquire: (workspaceId, workflowId, member, at, leaseUntil, limit) =>
      Effect.sync(() => {
        const taken = lane(workspaceId, workflowId);

        for (const [id, until] of taken) if (until <= at) taken.delete(id);

        if (!taken.has(member) && taken.size >= limit) return false;

        taken.set(member, leaseUntil);

        return true;
      }),
    release: (workspaceId, workflowId, member) =>
      Effect.sync(() => {
        lane(workspaceId, workflowId).delete(member);
      }),
  };

  return {
    slots,
    holding: (workspaceId: string, workflowId: string): readonly string[] => [
      ...lane(workspaceId, workflowId).keys(),
    ],
  };
}
