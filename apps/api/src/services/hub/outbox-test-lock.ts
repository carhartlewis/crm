import { Client } from "pg";

/**
 * Tests only. The integration suites that dispatch share one `workflow_event` outbox, and a
 * dispatch routes every workspace's events through its own hub's listeners. So they take turns:
 * each holds this session lock from its start to its end. It is taken in the server's `postgres`
 * database, so a suite that watches its own database's lock waits never sees another suite queue.
 * Returns the release; without a database it holds nothing.
 */
export async function holdOutbox(databaseUrl: string | null) {
  if (databaseUrl === null) return async () => {};

  const url = new URL(databaseUrl);

  url.pathname = "/postgres";

  const client = new Client({ connectionString: url.href });

  await client.connect();
  await client.query("SELECT pg_advisory_lock(hashtext('comp:test:outbox'))");

  return () => client.end();
}
