/*
 * The agent's evidence evals (`apps/agent/agents/comp/evals/evidence`, ADR 0058) run against the
 * local `turbo dev` API: eve lists the `connections` gateway's tools before it applies its stubs,
 * and the gateway lists them only for a member of a workspace. This adds one eval member, their
 * workspace and a Google Workspace connection with placeholder tokens (sealed with this API's
 * secret, so the gateway opens it), and removes them again. The evals stub every call, so the
 * placeholder tokens never reach Google.
 *
 *   bun scripts/eval-fixtures.ts seed <userId> <workspaceId> [--google]
 *   bun scripts/eval-fixtures.ts drop <userId> <workspaceId>
 *
 * `--google` adds the Google Workspace connection; without it the workspace has no connection.
 *
 * Local databases only, like `db:migrate`: it refuses a remote host.
 */
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Pool } from "pg";
import {
  connectionAssociatedData,
  createCredentialSealer,
} from "../src/domains/connections/credentials.ts";

const [command, userId, workspaceId, flag] = process.argv.slice(2);
const withGoogle = flag === "--google";
const databaseUrl = process.env["DATABASE_URL"] ?? "";
const secret = process.env["BETTER_AUTH_SECRET"] ?? "";

if ((command !== "seed" && command !== "drop") || !userId || !workspaceId) {
  console.error("Usage: bun scripts/eval-fixtures.ts seed|drop <userId> <workspaceId> [--google]");
  process.exit(2);
}

const host = URL.parse(databaseUrl)?.hostname ?? "";

if (host !== "localhost" && host !== "127.0.0.1") {
  console.error("eval fixtures: only a local database (DATABASE_URL on localhost).");
  process.exit(2);
}

const pool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });

async function seed(user: string, workspace: string, google: boolean) {
  await pool.query(
    `INSERT INTO workspace (id, name, slug, website, "createdAt")
     VALUES ($1, 'Eval Acme', $1, 'https://acme.example', now()) ON CONFLICT (id) DO NOTHING`,
    [workspace],
  );
  await pool.query(
    `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
     VALUES ($1, 'Eva Eval', $2, true, now(), now()) ON CONFLICT (id) DO NOTHING`,
    [user, `${user}@acme.example`],
  );
  await pool.query(
    `INSERT INTO member (id, "organizationId", "userId", role, "createdAt")
     VALUES ($1, $2, $3, 'owner', now()) ON CONFLICT DO NOTHING`,
    [`mem_${workspace}_${user}`, workspace, user],
  );

  if (!google) return;

  const existing = await pool.query(
    "SELECT 1 FROM connection WHERE workspace_id = $1 AND integration = 'google-workspace'",
    [workspace],
  );

  if (existing.rowCount) return;

  const vendorId = createId(ID_PREFIXES.vendor);
  const connectionId = createId(ID_PREFIXES.connection);

  await pool.query(
    `INSERT INTO vendor (id, workspace_id, name, status) VALUES ($1, $2, 'Google Workspace', 'active')`,
    [vendorId, workspace],
  );

  const credentials = await createCredentialSealer(secret).seal(
    connectionAssociatedData(workspace, connectionId),
    JSON.stringify({
      kind: "oauth",
      client: "google-admin",
      tokens: { access_token: "eval-placeholder", expires_at: Date.now() + 365 * 86_400_000 },
    }),
  );

  await pool.query(
    `INSERT INTO connection
       (id, workspace_id, vendor_id, integration, key, account_key, access, status, credentials,
        connected_by_id, created_at, updated_at)
     VALUES ($1, $2, $3, 'google-workspace', 'google-workspace', 'acme.example', 'read', 'active',
             $4, $5, now(), now())`,
    [connectionId, workspace, vendorId, credentials, user],
  );
}

async function drop(user: string, workspace: string) {
  // The workspace cascades to its members, vendors and connections; the user goes with their
  // last eval workspace.
  await pool.query("DELETE FROM workspace WHERE id = $1", [workspace]);
  await pool.query(
    'DELETE FROM "user" WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM member WHERE "userId" = $1)',
    [user],
  );
}

try {
  if (secret.length < 32) throw new Error("BETTER_AUTH_SECRET is not set for this API.");

  await (command === "seed" ? seed(userId, workspaceId, withGoogle) : drop(userId, workspaceId));
} finally {
  await pool.end();
}
