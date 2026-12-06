/** The Kv calls memory makes (ADR 0062): each Redis call is one named effect. */
import type { BatchKv } from "@comp/core/kv";
import { storeCall } from "../../platform/failures.ts";

export const memoryKv = (kv: BatchKv) => ({
  get: (key: string) => storeCall("memory.kv.get", () => kv.get(key)),
  /** Many keys in one read; values come back in the keys' order. */
  getMany: (keys: readonly string[]) => storeCall("memory.kv.getMany", () => kv.getMany(keys)),
  set: (key: string, value: string, ttlSeconds: number) =>
    storeCall("memory.kv.set", () => kv.set(key, value, ttlSeconds)),
  /** Counts up; the TTL applies only when the key is created. */
  increment: (key: string, ttlSeconds: number) =>
    storeCall("memory.kv.increment", () => kv.increment(key, ttlSeconds)),
  delete: (key: string) => storeCall("memory.kv.delete", () => kv.delete(key)),
});

export type MemoryKv = ReturnType<typeof memoryKv>;
