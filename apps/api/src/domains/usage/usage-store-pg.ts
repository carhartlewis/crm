/** The Postgres adapter of `UsageStore` (ADR 0062). */
import type { Pool } from "pg";
import { storeCall } from "../../platform/failures.ts";
import type { UsageStoreService } from "./usage-store.ts";

const GROUP_SQL: Record<
  "day" | "member" | "origin" | "job",
  { key: string; label: string; join: string }
> = {
  day: { key: `to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD')`, label: "NULL", join: "" },
  member: {
    key: "coalesce(e.user_id, '')",
    label: "min(u.name)",
    join: 'LEFT JOIN "user" u ON u.id = e.user_id',
  },
  origin: { key: "e.origin", label: "NULL", join: "" },
  job: { key: "e.contract", label: "NULL", join: "" },
};

export function pgUsageStore(pool: Pool): UsageStoreService {
  return {
    role: (workspaceId, userId) =>
      storeCall("usage.role", async () => {
        const result = await pool.query<{ role: string }>(
          'SELECT role FROM "member" WHERE "organizationId" = $1 AND "userId" = $2 LIMIT 1',
          [workspaceId, userId],
        );

        return result.rows[0]?.role ?? null;
      }),
    markupBps: (workspaceId) =>
      storeCall("usage.markupBps", async () => {
        const result = await pool.query<{ usage_markup_bps: number }>(
          "SELECT usage_markup_bps FROM workspace_setting WHERE workspace_id = $1",
          [workspaceId],
        );

        return result.rows[0]?.usage_markup_bps ?? 0;
      }),
    grouped: (workspaceId, { start, end }, by) =>
      storeCall("usage.grouped", async () => {
        const group = GROUP_SQL[by];

        const result = await pool.query<{
          key: string;
          label: string | null;
          calls: string;
          price: string;
          cost: string;
        }>(
          `SELECT ${group.key} AS key, ${group.label} AS label, count(*) AS calls,
                  coalesce(sum(e.price_micro), 0) AS price, coalesce(sum(e.cost_micro), 0) AS cost
             FROM usage_event e ${group.join}
            WHERE e.workspace_id = $1 AND e.created_at >= $2 AND e.created_at < $3
            GROUP BY 1
            ORDER BY 1`,
          [workspaceId, start, end],
        );

        return result.rows.map((row) => ({
          key: row.key,
          label: row.label,
          calls: Number(row.calls),
          price: Number(row.price),
          cost: Number(row.cost),
        }));
      }),
    rows: (workspaceId, { start, end }) =>
      storeCall("usage.rows", async () => {
        const result = await pool.query<{
          created_at: Date;
          member: string | null;
          origin: string;
          contract: string;
          outcome: string;
          record_kind: string | null;
          record_id: string | null;
          price_micro: number;
          cost_micro: number;
        }>(
          `SELECT e.created_at, u.name AS member, e.origin, e.contract, e.outcome, e.record_kind,
                  e.record_id, e.price_micro, e.cost_micro
             FROM usage_event e LEFT JOIN "user" u ON u.id = e.user_id
            WHERE e.workspace_id = $1 AND e.created_at >= $2 AND e.created_at < $3
            ORDER BY e.created_at`,
          [workspaceId, start, end],
        );

        return result.rows.map((row) => ({
          createdAt: row.created_at,
          member: row.member ?? "Former member",
          origin: row.origin,
          contract: row.contract,
          outcome: row.outcome,
          recordKind: row.record_kind,
          recordId: row.record_id,
          priceMicro: row.price_micro,
          costMicro: row.cost_micro,
        }));
      }),
    record: (workspaceId, recordId) =>
      storeCall("usage.record", async () => {
        const result = await pool.query<{ calls: string; price: string }>(
          `SELECT count(*) AS calls, coalesce(sum(price_micro), 0) AS price
             FROM usage_event WHERE workspace_id = $1 AND record_id = $2`,
          [workspaceId, recordId],
        );

        return {
          calls: Number(result.rows[0]?.calls ?? 0),
          price: Number(result.rows[0]?.price ?? 0),
        };
      }),
  };
}
