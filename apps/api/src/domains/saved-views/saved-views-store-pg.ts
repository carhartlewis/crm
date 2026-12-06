/** The Postgres adapter of `SavedViewStore` (ADR 0062). */
import type { Pool, PoolClient } from "pg";
import { storeCall } from "../../platform/failures.ts";
import { pgTransact } from "../../platform/txid.ts";
import type { SavedViewStoreService, SavedViewTx } from "./saved-views-store.ts";

interface Row {
  id: string;
  workspace_id: string;
  owner_id: string | null;
  entity: string;
  name: string;
  shared: boolean;
  query: string;
}

function viewTx(client: PoolClient): SavedViewTx {
  return {
    isMember: (workspaceId, userId) =>
      storeCall(
        "savedViews.isMember",
        async () =>
          (
            await client.query(
              'SELECT 1 FROM member WHERE "organizationId" = $1 AND "userId" = $2',
              [workspaceId, userId],
            )
          ).rowCount === 1,
      ),
    exists: (id) =>
      storeCall(
        "savedViews.exists",
        async () =>
          (await client.query("SELECT 1 FROM saved_view WHERE id = $1", [id])).rowCount === 1,
      ),
    get: (workspaceId, id) =>
      storeCall("savedViews.get", async () => {
        const { rows } = await client.query<Row>(
          "SELECT id, workspace_id, owner_id, entity, name, shared, query FROM saved_view WHERE workspace_id = $1 AND id = $2",
          [workspaceId, id],
        );

        const row = rows[0];

        return row
          ? {
              id: row.id,
              workspaceId: row.workspace_id,
              ownerId: row.owner_id,
              entity: row.entity,
              name: row.name,
              shared: row.shared,
              query: row.query,
            }
          : null;
      }),
    insert: (row) =>
      storeCall("savedViews.insert", async () => {
        await client.query(
          `INSERT INTO saved_view (id, workspace_id, owner_id, entity, name, shared, query)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [row.id, row.workspaceId, row.ownerId, row.entity, row.name, row.shared, row.query],
        );
      }),
    update: (workspaceId, id, patch) =>
      storeCall("savedViews.update", async () => {
        // Always stamps `updated_at`, so even an empty patch reaches the shape with its txid.
        await client.query(
          `UPDATE saved_view SET
             name = COALESCE($3, name),
             query = COALESCE($4, query),
             shared = COALESCE($5, shared),
             updated_at = now()
           WHERE workspace_id = $1 AND id = $2`,
          [workspaceId, id, patch.name ?? null, patch.query ?? null, patch.shared ?? null],
        );
      }),
    remove: (workspaceId, id) =>
      storeCall("savedViews.remove", async () => {
        await client.query("DELETE FROM saved_view WHERE workspace_id = $1 AND id = $2", [
          workspaceId,
          id,
        ]);
      }),
  };
}

/** The Postgres store on the shared pool; each transaction reads `pg_current_xact_id()`. */
export function pgSavedViewStore(pool: Pool): SavedViewStoreService {
  return {
    transact: (fn) => pgTransact(pool, "savedViews.transact", (client) => fn(viewTx(client))),
  };
}
