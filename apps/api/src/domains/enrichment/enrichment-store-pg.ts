/** The Postgres adapter of `EnrichmentStore`, with the shared answer cache in Redis. */
import type { Kv } from "@comp/core/kv";
import type { Pool } from "pg";
import { storeCall } from "../../platform/failures.ts";
import type { EnrichmentStoreService } from "./enrichment-store.ts";

export function pgEnrichmentStore(pool: Pool, kv: Kv): EnrichmentStoreService {
  return {
    isMember: (workspaceId, userId) =>
      storeCall(
        "enrichment.isMember",
        async () =>
          ((
            await pool.query(
              'SELECT 1 FROM "member" WHERE "organizationId" = $1 AND "userId" = $2 LIMIT 1',
              [workspaceId, userId],
            )
          ).rowCount ?? 0) > 0,
      ),
    markupBps: (workspaceId) =>
      storeCall("enrichment.markupBps", async () => {
        const result = await pool.query<{ usage_markup_bps: number }>(
          "SELECT usage_markup_bps FROM workspace_setting WHERE workspace_id = $1",
          [workspaceId],
        );

        return result.rows[0]?.usage_markup_bps ?? 0;
      }),
    record: (row) =>
      storeCall("enrichment.record", async () => {
        // A retried call keeps its provider call id: it is counted once.
        await pool.query(
          `INSERT INTO usage_event (id, workspace_id, user_id, kind, origin, contract, outcome,
             cost_micro, price_micro, record_kind, record_id, provider_call_id, served_by)
           VALUES ($1, $2, $3, 'enrichment', $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (provider_call_id) DO NOTHING`,
          [
            row.id,
            row.workspaceId,
            row.userId,
            row.origin,
            row.contract,
            row.outcome,
            row.costMicro,
            row.priceMicro,
            row.recordKind,
            row.recordId,
            row.providerCallId,
            row.servedBy,
          ],
        );
      }),
    cached: (key) => storeCall("enrichment.cached", () => kv.get(key)),
    cache: (key, value, ttlSeconds) =>
      storeCall("enrichment.cache", () => kv.set(key, value, ttlSeconds)),
  };
}
