/** In-memory `UsageStore` for tests (ADR 0062). */
import { Effect } from "effect";
import type { UsageStoreService } from "./usage-store.ts";

/** A usage store for tests: one owner (`user_1` in `ws_a`) and no paid calls yet. */
export const emptyUsage: UsageStoreService = {
  role: (workspaceId, userId) =>
    Effect.succeed(workspaceId === "ws_a" && userId === "user_1" ? "owner" : null),
  markupBps: () => Effect.succeed(0),
  grouped: () => Effect.succeed([]),
  rows: () => Effect.succeed([]),
  record: () => Effect.succeed({ calls: 0, price: 0 }),
};
