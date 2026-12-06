import type { Kv } from "@comp/core/kv";
import type { Effect } from "effect";
import { type StoreError, storeCall } from "../../../platform/failures.ts";

/**
 * The engine's and the step gateway's Redis marks (`@comp/core/kv`) as effects: each call is one
 * named effect that fails with a `StoreError`.
 */
export interface EffectKv {
  readonly get: (key: string) => Effect.Effect<string | null, StoreError>;
  readonly set: (
    key: string,
    value: string,
    ttlSeconds?: number,
  ) => Effect.Effect<void, StoreError>;
  /** Reads the key and deletes it in one step. */
  readonly take: (key: string) => Effect.Effect<string | null, StoreError>;
  /** Adds one; the TTL starts at the first increment. The new count. */
  readonly increment: (key: string, ttlSeconds: number) => Effect.Effect<number, StoreError>;
  readonly delete: (key: string) => Effect.Effect<void, StoreError>;
}

export function effectKv(kv: Kv): EffectKv {
  return {
    get: (key) => storeCall("kv.get", () => kv.get(key)),
    set: (key, value, ttlSeconds) => storeCall("kv.set", () => kv.set(key, value, ttlSeconds)),
    take: (key) => storeCall("kv.take", () => kv.take(key)),
    increment: (key, ttlSeconds) => storeCall("kv.increment", () => kv.increment(key, ttlSeconds)),
    delete: (key) => storeCall("kv.delete", () => kv.delete(key)),
  };
}
