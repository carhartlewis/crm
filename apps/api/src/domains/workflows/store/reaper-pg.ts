import type { Pool } from "pg";
import { storeCall } from "../../../platform/failures.ts";
import type { WorkflowStoreService } from "../workflow-store.ts";
import { LIVE, many } from "./sql-pg.ts";
import { runOf } from "./rows-pg.ts";
import type { RunStatusValue } from "@comp/workflows/model";

/** The reaper's reads on Postgres (spec 5.3): leases, stalled steps, idle waits, open records. */

/**
 * Companies and contacts whose research is open and that no live run of their research workflow
 * is about. The table names come from this file.
 */
const OPEN_RECORDS = ["company", "contact"]
  .map(
    (kind) => `SELECT '${kind}' AS kind, t.id, t.workspace_id, t.created_at FROM ${kind} t
        WHERE t.archived_at IS NULL AND t.enrichment_status IN ('pending', 'running')
          AND NOT EXISTS (
            SELECT 1 FROM workflow_run r JOIN workflow w ON w.id = r.workflow_id
             WHERE r.workspace_id = t.workspace_id AND r.subject_kind = '${kind}'
               AND r.subject_id = t.id AND r.status IN ${LIVE}
               AND w.preset_key = 'research-${kind}')`,
  )
  .join(" UNION ALL ");

interface PendingDbRow {
  kind: string;
  id: string;
  workspace_id: string;
  created_at: Date;
}

const pendingOf = (row: PendingDbRow) => ({
  kind: row.kind === "contact" ? ("contact" as const) : ("company" as const),
  id: row.id,
  workspaceId: row.workspace_id,
  createdAt: row.created_at,
});

export function pgReaperStore(
  pool: Pool,
): Pick<
  WorkflowStoreService,
  | "expiredLeases"
  | "liveRuns"
  | "stalledSteps"
  | "idleWaits"
  | "pendingRecords"
  | "unresearchedRecords"
  | "staleRecords"
> {
  return {
    expiredLeases: (at) =>
      storeCall("workflows.expiredLeases", () =>
        many(
          pool,
          `SELECT run_id, workspace_id, node_key, NULL::int AS item_index, eve_session_id
           FROM workflow_step_run step
          WHERE lease_until IS NOT NULL AND status IN ('running', 'waiting') AND lease_until < $1
            AND eve_session_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM workflow_run run
                         WHERE run.id = step.run_id AND run.driver = 'engine')
         UNION ALL
         SELECT run_id, workspace_id, node_key, "index" AS item_index, eve_session_id
           FROM workflow_step_item item
          WHERE lease_until IS NOT NULL AND status IN ('running', 'waiting') AND lease_until < $1
            AND eve_session_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM workflow_run run
                         WHERE run.id = item.run_id AND run.driver = 'engine')
         LIMIT 500`,
          [at],
          (row: {
            run_id: string;
            workspace_id: string;
            node_key: string;
            item_index: number | null;
            eve_session_id: string;
          }) => ({
            runId: row.run_id,
            workspaceId: row.workspace_id,
            nodeKey: row.node_key,
            itemIndex: row.item_index,
            sessionId: row.eve_session_id,
          }),
        ),
      ),

    liveRuns: (statuses, before, limit) =>
      storeCall("workflows.liveRuns", () =>
        many(
          pool,
          `SELECT * FROM workflow_run
          WHERE status IN ${LIVE} AND driver = 'engine' AND status = ANY($1::text[])
            AND created_at < $2
          ORDER BY created_at LIMIT $3`,
          [[...statuses], before, limit],
          runOf,
        ),
      ),

    stalledSteps: (before) =>
      storeCall("workflows.stalledSteps", () =>
        many(
          pool,
          `SELECT run_id, node_key, NULL::int AS item_index FROM workflow_step_run step
          WHERE status = 'running' AND eve_session_id IS NULL AND started_at < $1
            AND EXISTS (SELECT 1 FROM workflow_run run
                         WHERE run.id = step.run_id AND run.driver = 'engine')
         UNION ALL
         SELECT run_id, node_key, "index" AS item_index FROM workflow_step_item item
          WHERE status = 'running' AND eve_session_id IS NULL AND started_at < $1
            AND EXISTS (SELECT 1 FROM workflow_run run
                         WHERE run.id = item.run_id AND run.driver = 'engine')
         LIMIT 500`,
          [before],
          (row: { run_id: string; node_key: string; item_index: number | null }) => ({
            runId: row.run_id,
            nodeKey: row.node_key,
            itemIndex: row.item_index,
          }),
        ),
      ),

    idleWaits: (at, before) =>
      storeCall("workflows.idleWaits", () =>
        many(
          pool,
          `SELECT run.id FROM workflow_run run
          WHERE run.status = 'waiting' AND run.driver = 'engine' AND run.created_at < $2
            AND NOT EXISTS (
              SELECT 1 FROM workflow_step_run step
               WHERE step.run_id = run.id AND step.status = 'waiting'
                 AND (step.resume_at > $1 OR step.lease_until > $1))
            AND NOT EXISTS (
              SELECT 1 FROM workflow_step_item item
               WHERE item.run_id = run.id AND item.status IN ('running', 'waiting')
                 AND item.lease_until > $1)
          ORDER BY run.created_at
          LIMIT 500`,
          [at, before],
          (row: { id: string }) => row.id,
        ),
      ),

    pendingRecords: (limit, after) =>
      storeCall("workflows.pendingRecords", () =>
        many(
          pool,
          `SELECT kind, id, workspace_id, created_at FROM (${OPEN_RECORDS}) open
          WHERE $2::timestamptz IS NULL OR (created_at, id) > ($2::timestamptz, $3::text)
          ORDER BY created_at, id LIMIT $1`,
          [limit, after?.createdAt ?? null, after?.id ?? null],
          pendingOf,
        ),
      ),

    unresearchedRecords: (workspaceId, kind, limit) =>
      storeCall("workflows.unresearchedRecords", () =>
        many(
          pool,
          // The kind is checked by the type, so the table name is never user text.
          `SELECT '${kind === "contact" ? "contact" : "company"}' AS kind, t.id, t.workspace_id, t.created_at
           FROM ${kind === "contact" ? "contact" : "company"} t
          WHERE t.workspace_id = $1 AND t.archived_at IS NULL
            AND t.enrichment_status = 'pending'
            AND NOT EXISTS (
              SELECT 1 FROM workflow_run r JOIN workflow w ON w.id = r.workflow_id
               WHERE r.workspace_id = t.workspace_id AND r.subject_kind = $2 AND r.subject_id = t.id
                 AND w.preset_key = 'research-' || $2)
          ORDER BY t.created_at, t.id LIMIT $3`,
          [workspaceId, kind, limit],
          pendingOf,
        ),
      ),

    staleRecords: (before, limit) =>
      storeCall("workflows.staleRecords", () =>
        many(
          pool,
          `SELECT open.kind, open.id, open.workspace_id, open.created_at,
                last.id AS run_id, last.status AS run_status, last.skipped_reason AS run_skipped_reason,
                last.error AS run_error
           FROM (${OPEN_RECORDS}) open
           LEFT JOIN LATERAL (
             SELECT r.id, r.status, r.skipped_reason, r.error FROM workflow_run r
               JOIN workflow w ON w.id = r.workflow_id AND w.preset_key = 'research-' || open.kind
              WHERE r.workspace_id = open.workspace_id AND r.subject_kind = open.kind
                AND r.subject_id = open.id
              ORDER BY r.created_at DESC LIMIT 1) last ON true
          WHERE open.created_at < $1
          ORDER BY open.created_at, open.id LIMIT $2`,
          [before, limit],
          (
            row: PendingDbRow & {
              run_id: string | null;
              run_status: RunStatusValue | null;
              run_skipped_reason: string | null;
              run_error: string | null;
            },
          ) => ({
            ...pendingOf(row),
            lastRun:
              row.run_id && row.run_status
                ? {
                    id: row.run_id,
                    status: row.run_status,
                    skippedReason: row.run_skipped_reason,
                    error: row.run_error,
                  }
                : null,
          }),
        ),
      ),
  };
}
