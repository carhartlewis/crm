import { describe, expect, test } from "bun:test";
import { isLocalUrl, type RenameRedis, renameKeys } from "./rename-redis.ts";

/**
 * An in-memory Redis with TTLs. SCAN pages two keys at a time over the keys that existed when
 * the scan began, as Redis guarantees for keys present throughout.
 */
function memoryRedis(entries: Record<string, { value: string; ttl?: number }>) {
  const store = new Map(Object.entries(entries));
  let all: string[] = [];

  const redis: RenameRedis = {
    scan: async (cursor, match) => {
      const prefix = match.slice(0, -1);
      const start = Number(cursor);

      if (start === 0) all = [...store.keys()].toSorted();

      const page = all.slice(start, start + 2).filter((key) => key.startsWith(prefix));
      const next = start + 2 >= all.length ? "0" : String(start + 2);

      return [next, page];
    },
    renameIfFree: async (from, to) => {
      const entry = store.get(from);

      if (!entry || store.has(to)) return false;

      store.delete(from);
      store.set(to, entry);

      return true;
    },
  };

  return { redis, store };
}

describe("rename:redis", () => {
  test("renames every crm key to comp and keeps its value and TTL", async () => {
    const { redis, store } = memoryRedis({
      "crm:session:abc": { value: "s", ttl: 600 },
      "crm:bull:workflows:42": { value: "job" },
      "crm:workflow:slots:wf_1": { value: "3", ttl: 30 },
      "other:key": { value: "x" },
    });

    const result = await renameKeys(redis);

    expect(result).toEqual({ renamed: 3, kept: [] });
    expect(Object.fromEntries(store)).toEqual({
      "comp:session:abc": { value: "s", ttl: 600 },
      "comp:bull:workflows:42": { value: "job" },
      "comp:workflow:slots:wf_1": { value: "3", ttl: 30 },
      "other:key": { value: "x" },
    });
  });

  test("never overwrites a comp key, and a second run changes nothing", async () => {
    const { redis, store } = memoryRedis({
      "crm:session:abc": { value: "old" },
      "comp:session:abc": { value: "new" },
      "crm:chat:history:cht_1": { value: "[]" },
    });

    expect(await renameKeys(redis)).toEqual({ renamed: 1, kept: ["crm:session:abc"] });
    expect(store.get("comp:session:abc")).toEqual({ value: "new" });

    const before = Object.fromEntries(store);

    expect(await renameKeys(redis)).toEqual({ renamed: 0, kept: ["crm:session:abc"] });
    expect(Object.fromEntries(store)).toEqual(before);
  });

  test("only a local Redis is local", () => {
    expect(isLocalUrl("redis://localhost:56379")).toBe(true);
    expect(isLocalUrl("redis://127.0.0.1:6379")).toBe(true);
    expect(isLocalUrl("rediss://cache.example.com:6379")).toBe(false);
  });
});
