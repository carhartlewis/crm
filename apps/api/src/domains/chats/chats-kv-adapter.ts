/** The Kv calls chats make (ADR 0062): each Redis call is one named effect. */
import type { Kv as KvStore } from "@comp/core/kv";
import { storeCall } from "../../platform/failures.ts";

export const chatsKv = (kv: KvStore) => ({
  get: (key: string) => storeCall("chats.kv.get", () => kv.get(key)),
  set: (key: string, value: string, ttlSeconds: number) =>
    storeCall("chats.kv.set", () => kv.set(key, value, ttlSeconds)),
  /** Reads and deletes a key at once. */
  take: (key: string) => storeCall("chats.kv.take", () => kv.take(key)),
  delete: (key: string) => storeCall("chats.kv.delete", () => kv.delete(key)),
});

export type ChatsKv = ReturnType<typeof chatsKv>;
