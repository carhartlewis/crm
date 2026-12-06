import type { Pool } from "pg";
import { storeCall } from "../../../platform/failures.ts";
import type { WorkflowStoreService } from "../workflow-store.ts";
import { LIVE, setClause, one, many, changed, transaction } from "./sql-pg.ts";
import { workflowOf, stepOf, itemOf } from "./rows-pg.ts";

/** Steps, items, workflow counters, people and the research mirror on Postgres (spec 5, 7). */

export function pgStepStore(
  pool: Pool,
): Pick<
  WorkflowStoreService,
  | "steps"
  | "updateStep"
  | "items"
  | "insertItems"
  | "updateItem"
  | "cancelPendingItems"
  | "cancelRun"
  | "countRun"
  | "suspendWorkflow"
  | "hasLiveRun"
  | "presetWorkflow"
  | "isMember"
  | "workspaceOwner"
  | "user"
  | "setEnrichment"
> {
  return {
    steps: (runId) =>
      storeCall("workflows.steps", () =>
        many(pool, "SELECT * FROM workflow_step_run WHERE run_id = $1", [runId], stepOf),
      ),

    updateStep: (runId, nodeKey, patch, from) =>
      storeCall("workflows.updateStep", async () => {
        const set = setClause(patch, 4);

        return set.sql
          ? changed(
              pool,
              `UPDATE workflow_step_run SET ${set.sql}
              WHERE run_id = $1 AND node_key = $2 AND ($3::text[] IS NULL OR status = ANY($3::text[]))`,
              [runId, nodeKey, from ? [...from] : null, ...set.values],
            )
          : false;
      }),

    items: (runId, nodeKey) =>
      storeCall("workflows.items", () =>
        many(
          pool,
          'SELECT * FROM workflow_step_item WHERE run_id = $1 AND node_key = $2 ORDER BY "index"',
          [runId, nodeKey],
          itemOf,
        ),
      ),

    insertItems: (run, nodeKey, batches) =>
      storeCall("workflows.insertItems", async () => {
        if (batches.length === 0) return;

        await pool.query(
          `INSERT INTO workflow_step_item (id, workspace_id, run_id, node_key, "index", items)
         SELECT item.id, $1, $2, $3, item.position - 1, item.items::jsonb
           FROM unnest($4::text[], $5::text[]) WITH ORDINALITY AS item(id, items, position)
         ON CONFLICT DO NOTHING`,
          [
            run.workspaceId,
            run.id,
            nodeKey,
            batches.map((batch) => batch.id),
            batches.map((batch) => JSON.stringify(batch.items)),
          ],
        );
      }),

    updateItem: (runId, nodeKey, index, patch, from) =>
      storeCall("workflows.updateItem", async () => {
        const set = setClause(patch, 5);

        return set.sql
          ? changed(
              pool,
              `UPDATE workflow_step_item SET ${set.sql}
              WHERE run_id = $1 AND node_key = $2 AND "index" = $3
                AND ($4::text[] IS NULL OR status = ANY($4::text[]))`,
              [runId, nodeKey, index, from ? [...from] : null, ...set.values],
            )
          : false;
      }),

    cancelPendingItems: (runId) =>
      storeCall("workflows.cancelPendingItems", async () => {
        await pool.query(
          "UPDATE workflow_step_item SET status = 'canceled', finished_at = now() WHERE run_id = $1 AND status = 'pending'",
          [runId],
        );
      }),

    cancelRun: (runId, finishedAt) =>
      storeCall("workflows.cancelRun", () =>
        transaction(pool, async (client) => {
          const ended = await changed(
            client,
            // A run the hub or the scans drive ends with its delivery or scan (ADR 0057).
            `UPDATE workflow_run SET status = 'canceled', finished_at = $2
            WHERE id = $1 AND status IN ${LIVE} AND driver = 'engine'`,
            [runId, finishedAt],
          );

          if (!ended) return null;

          await client.query(
            "UPDATE workflow_step_item SET status = 'canceled', finished_at = now() WHERE run_id = $1 AND status = 'pending'",
            [runId],
          );

          // A stopped run's scheduled captures leave the desktop app's queue (ADR 0061).
          await client.query(
            `UPDATE desktop_capture_job
                SET status = 'failed', error = 'The run was stopped.', finished_at = now()
              WHERE run_id = $1 AND status = 'pending'`,
            [runId],
          );

          const row = (
            await client.query<{ txid: string }>("SELECT pg_current_xact_id()::xid::text AS txid")
          ).rows[0];

          const txid = Number(row?.txid);

          if (!Number.isSafeInteger(txid))
            throw new Error(`Unexpected transaction id: ${row?.txid}`);

          return { txid };
        }),
      ),

    countRun: (workflowId, failed) =>
      storeCall(
        "workflows.countRun",
        async () =>
          (await one(
            pool,
            `UPDATE workflow SET consecutive_failures = CASE WHEN $2 THEN consecutive_failures + 1 ELSE 0 END
          WHERE id = $1 RETURNING consecutive_failures`,
            [workflowId, failed],
            (row: { consecutive_failures: number }) => row.consecutive_failures,
          )) ?? 0,
      ),

    suspendWorkflow: (workflowId, reason) =>
      storeCall("workflows.suspendWorkflow", async () => {
        await pool.query(
          "UPDATE workflow SET suspended_reason = $2, updated_at = now() WHERE id = $1",
          [workflowId, reason],
        );
      }),

    hasLiveRun: (workspaceId, workflowId, subjectKind, subjectId) =>
      storeCall("workflows.hasLiveRun", async () =>
        changed(
          pool,
          `SELECT 1 FROM workflow_run
          WHERE workspace_id = $1 AND workflow_id = $2 AND subject_kind = $3 AND subject_id = $4
            AND status IN ${LIVE}
          LIMIT 1`,
          [workspaceId, workflowId, subjectKind, subjectId],
        ),
      ),

    presetWorkflow: (workspaceId, presetKey) =>
      storeCall("workflows.presetWorkflow", () =>
        one(
          pool,
          "SELECT * FROM workflow WHERE workspace_id = $1 AND preset_key = $2",
          [workspaceId, presetKey],
          workflowOf,
        ),
      ),

    isMember: (workspaceId, userId) =>
      storeCall("workflows.isMember", () =>
        changed(
          pool,
          'SELECT 1 FROM "member" WHERE "organizationId" = $1 AND "userId" = $2 LIMIT 1',
          [workspaceId, userId],
        ),
      ),

    workspaceOwner: (workspaceId) =>
      storeCall("workflows.workspaceOwner", () =>
        one(
          pool,
          `SELECT "userId" AS user_id FROM "member" WHERE "organizationId" = $1
          ORDER BY (role = 'owner') DESC, "createdAt" LIMIT 1`,
          [workspaceId],
          (row: { user_id: string }) => row.user_id,
        ),
      ),

    user: (userId) =>
      storeCall("workflows.user", () =>
        one(
          pool,
          'SELECT name, email FROM "user" WHERE id = $1',
          [userId],
          (row: { name: string; email: string }) => ({
            name: row.name,
            email: row.email,
          }),
        ),
      ),

    setEnrichment: (kind, workspaceId, recordId, status, error) =>
      storeCall("workflows.setEnrichment", async () => {
        // The kind is checked by the type, so the table name is never user text.
        const table = kind === "company" ? "company" : "contact";

        // `enriched_at` marks when research last finished; the research presets' `load` step skips
        // a record researched in the last 30 days.
        await pool.query(
          `UPDATE ${table} SET enrichment_status = $3, enrichment_error = $4, updated_at = now(),
                enriched_at = CASE WHEN $3 = 'complete' THEN now() ELSE enriched_at END
          WHERE id = $1 AND workspace_id = $2
            AND (enrichment_status IS DISTINCT FROM $3 OR enrichment_error IS DISTINCT FROM $4)`,
          [recordId, workspaceId, status, error],
        );
      }),
  };
}
