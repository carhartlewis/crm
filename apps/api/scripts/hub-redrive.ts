import { createDb } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Pool } from "pg";
import { pgHubStore } from "../src/services/hub/hub-store-pg.ts";
import { parseHubArgs } from "./hub-cli.ts";

/**
 * `bun run hub:redrive --listener <id> [--workspace <id>] [--since <date>]` (spec 8.7): sets the
 * listener's failed deliveries back to `pending` with no attempts. The API's minute `repair` job
 * queues them, so the API needs no restart.
 */

if (import.meta.main) {
  const parsed = parseHubArgs(process.argv.slice(2), true);

  if (!parsed.ok) {
    console.error(`hub:redrive: ${parsed.error}`);
    process.exit(1);
  }

  const url = process.env["DATABASE_URL"];

  if (!url) {
    console.error("hub:redrive: DATABASE_URL is missing (see apps/api/.env.example).");
    process.exit(1);
  }

  const pool = new Pool({ connectionString: url });

  try {
    const store = pgHubStore(pool, createDb(pool), () => createId(ID_PREFIXES.hub_delivery));
    const { listener, workspaceId, since } = parsed.options;
    const moved = await store.redrive({ listener, workspaceId, since }, new Date());

    console.log(`hub:redrive: ${moved} failed deliveries of ${listener} are pending again.`);
  } finally {
    await pool.end();
  }
}
