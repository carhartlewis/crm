import { RedisClient } from "bun";

/**
 * `bun run rename:redis` (spec 4.1, step 4): renames every `crm:*` key to `comp:*`, the BullMQ
 * keys (`crm:bull:*`) among them. Run it while the API and the agent are stopped. RENAMENX keeps
 * each key's TTL and never overwrites a `comp:*` key, so sessions, rate limits, the shared
 * enrichment cache, chat history and delayed jobs stay, and a second run changes nothing.
 */

export const FROM_PREFIX = "crm:";
export const TO_PREFIX = "comp:";

/** The Redis commands the rename needs. */
export interface RenameRedis {
  /** One SCAN step: the next cursor and the keys it found. */
  scan(cursor: string, match: string): Promise<[string, string[]]>;
  /** RENAMENX: true when renamed, false when `to` already exists. */
  renameIfFree(from: string, to: string): Promise<boolean>;
}

export interface RenameResult {
  renamed: number;
  /** Keys left as they were because their `comp:` key already exists. */
  kept: string[];
}

export async function renameKeys(redis: RenameRedis): Promise<RenameResult> {
  const result: RenameResult = { renamed: 0, kept: [] };
  let cursor = "0";

  do {
    // oxlint-disable-next-line no-await-in-loop -- SCAN pages one after another.
    const [next, keys] = await redis.scan(cursor, `${FROM_PREFIX}*`);

    for (const key of keys) {
      if (!key.startsWith(FROM_PREFIX)) continue;

      const to = `${TO_PREFIX}${key.slice(FROM_PREFIX.length)}`;

      // oxlint-disable-next-line no-await-in-loop -- one rename after another.
      if (await redis.renameIfFree(key, to)) result.renamed += 1;
      else result.kept.push(key);
    }

    cursor = next;
  } while (cursor !== "0");

  return result;
}

/** Whether a Redis URL points at this machine. */
export function isLocalUrl(url: string) {
  const host = new URL(url).hostname;

  return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
}

function bunRedis(client: RedisClient): RenameRedis {
  return {
    scan: async (cursor, match) => {
      // SAFETY: SCAN always answers a two-element array: the next cursor and a page of keys.
      const [next, keys] = (await client.send("SCAN", [
        cursor,
        "MATCH",
        match,
        "COUNT",
        "500",
      ])) as [string, string[]];

      return [String(next), keys];
    },
    renameIfFree: async (from, to) => Number(await client.send("RENAMENX", [from, to])) === 1,
  };
}

if (import.meta.main) {
  const url = process.env["REDIS_URL"] ?? "redis://localhost:56379";

  if (!isLocalUrl(url) && process.env["ALLOW_REMOTE_MIGRATE"] !== "1") {
    console.error(
      `rename:redis: refusing non-local Redis host "${new URL(url).hostname}". Set ALLOW_REMOTE_MIGRATE=1 to override.`,
    );
    process.exit(1);
  }

  const client = new RedisClient(url);
  const result = await renameKeys(bunRedis(client));

  client.close();
  console.log(`rename:redis: renamed ${result.renamed} keys from ${FROM_PREFIX}* to ${TO_PREFIX}*`);

  if (result.kept.length > 0) {
    console.log(
      `rename:redis: kept ${result.kept.length} keys whose ${TO_PREFIX} key already exists:\n${result.kept.join("\n")}`,
    );
  }
}
