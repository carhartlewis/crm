/**
 * The Redis keys of connections (pending starts, tool lists, logos), each call one named effect.
 * Redis failing is an outage: a `StoreError`, which the service method makes a defect.
 */
import type { Kv } from "@comp/core/kv";
import { storeCall } from "../../platform/failures.ts";

export const kvGet = (kv: Kv, key: string) => storeCall("connections.kv.get", () => kv.get(key));

export const kvTake = (kv: Kv, key: string) => storeCall("connections.kv.take", () => kv.take(key));

export const kvSet = (kv: Kv, key: string, value: string, ttlSeconds: number) =>
  storeCall("connections.kv.set", () => kv.set(key, value, ttlSeconds));

export const kvDelete = (kv: Kv, key: string) =>
  storeCall("connections.kv.delete", () => kv.delete(key));
