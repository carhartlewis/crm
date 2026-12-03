import { createDb } from "@comp/core/db";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Pool } from "pg";
import { createHubQueue } from "../src/services/hub/hub-bullmq.ts";
import { pgHubStore } from "../src/services/hub/hub-store-pg.ts";
import { LISTENERS } from "../src/services/hub/listeners/index.ts";
import { parseHubArgs } from "./hub-cli.ts";

/**
 * `bun run hub:reconcile --listener <id> [--workspace <id>]` (spec 8.8): queues a `reconcile` job
 * of the listener for one workspace, or for every workspace. The API's hub worker runs them, each
 * in one transaction.
 */

if (import.meta.main) {
  const parsed = parseHubArgs(process.argv.slice(2), false);

  if (!parsed.ok) {
    console.error(`hub:reconcile: ${parsed.error}`);
    process.exit(1);
  }

  const { listener: id, workspaceId } = parsed.options;
  const listener = LISTENERS.find((entry) => entry.id === id);

  if (!listener) {
    console.error(`hub:reconcile: no listener ${id}.`);
    process.exit(1);
  }

  const databaseUrl = process.env["DATABASE_URL"];
  const redisUrl = process.env["REDIS_URL"];

  if (!databaseUrl || !redisUrl) {
    console.error(
      "hub:reconcile: DATABASE_URL and REDIS_URL are required (see apps/api/.env.example).",
    );
    process.exit(1);
  }

  const pool = new Pool({ connectionString: databaseUrl });
  const { queue, jobs } = createHubQueue(redisUrl);

  try {
    const store = pgHubStore(pool, createDb(pool), () => createId(ID_PREFIXES.hub_delivery));
    const workspaces = workspaceId ? [workspaceId] : await store.workspaces();
    const tag = `manual:${Date.now().toString(36)}`;

    for (const workspace of workspaces) {
      // oxlint-disable-next-line no-await-in-loop -- one job after another.
      await jobs.reconcile(
        { listener: id, workspaceId: workspace, version: listener.version },
        false,
        tag,
      );
    }

    console.log(`hub:reconcile: queued ${id} for ${workspaces.length} workspaces.`);
  } finally {
    await queue.close();
    await pool.end();
  }
}
