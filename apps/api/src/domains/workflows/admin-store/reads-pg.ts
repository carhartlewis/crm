import type { Pool } from "pg";
import { strongestRole } from "../../compliance/context.ts";
import { storeCall } from "../../../platform/failures.ts";
import type { MemberRole, SubjectRun, WorkflowAdminStoreService } from "../workflow-admin-store.ts";
import { backfillDraftColumns } from "../workflow-draft-columns-pg.ts";
import {
  itemOf,
  many,
  one,
  type RunDbRow,
  runOf,
  stepOf,
  versionOf,
  workflowOf,
} from "./sql-pg.ts";

/** The admin store's reads and the editor chat's session rows on Postgres. */
export function pgAdminReads(
  pool: Pool,
): Omit<
  WorkflowAdminStoreService,
  "createWorkflow" | "updateWorkflow" | "editDraft" | "undoDraft" | "publish"
> {
  return {
    backfillDraftColumns: () =>
      storeCall("workflowAdmin.backfillDraftColumns", () => backfillDraftColumns(pool)),

    connections: (workspaceId) =>
      storeCall("workflowAdmin.connections", () =>
        many(
          pool,
          "SELECT id, key, user_id FROM connection WHERE workspace_id = $1",
          [workspaceId],
          (row: { id: string; key: string; user_id: string | null }) => ({
            id: row.id,
            key: row.key,
            userId: row.user_id,
          }),
        ),
      ),

    role: (workspaceId, userId) =>
      storeCall("workflowAdmin.role", async () =>
        one(
          pool,
          'SELECT role FROM "member" WHERE "organizationId" = $1 AND "userId" = $2 LIMIT 1',
          [workspaceId, userId],
          // A comma-separated list, as the compliance API reads it: the strongest role counts.
          (row: { role: string }): MemberRole => strongestRole(row.role),
        ),
      ),

    users: (ids) =>
      storeCall("workflowAdmin.users", async () => {
        if (ids.length === 0) return new Map();

        const rows = await many(
          pool,
          'SELECT id, name, email FROM "user" WHERE id = ANY($1::text[])',
          [[...new Set(ids)]],
          (row: { id: string; name: string; email: string }) =>
            [row.id, { name: row.name, email: row.email }] as const,
        );

        return new Map(rows);
      }),

    workflow: (workspaceId, id) =>
      storeCall("workflowAdmin.workflow", () =>
        one(
          pool,
          "SELECT * FROM workflow WHERE id = $1 AND workspace_id = $2",
          [id, workspaceId],
          workflowOf,
        ),
      ),

    presetWorkflow: (workspaceId, presetKey) =>
      storeCall("workflowAdmin.presetWorkflow", () =>
        one(
          pool,
          "SELECT * FROM workflow WHERE workspace_id = $1 AND preset_key = $2",
          [workspaceId, presetKey],
          workflowOf,
        ),
      ),

    version: (workflowId, versionId) =>
      storeCall("workflowAdmin.version", () =>
        one(
          pool,
          "SELECT * FROM workflow_version WHERE id = $1 AND workflow_id = $2",
          [versionId, workflowId],
          versionOf,
        ),
      ),

    versions: (workflowId) =>
      storeCall("workflowAdmin.versions", () =>
        many(
          pool,
          "SELECT * FROM workflow_version WHERE workflow_id = $1 AND source <> 'preview' ORDER BY revision DESC",
          [workflowId],
          versionOf,
        ),
      ),

    run: (workspaceId, runId) =>
      storeCall("workflowAdmin.run", () =>
        one(
          pool,
          "SELECT * FROM workflow_run WHERE id = $1 AND workspace_id = $2",
          [runId, workspaceId],
          runOf,
        ),
      ),

    latestRun: (workflowId, preview) =>
      storeCall("workflowAdmin.latestRun", () =>
        one(
          pool,
          `SELECT * FROM workflow_run WHERE workflow_id = $1
            AND (trigger_type = 'preview') = $2
          ORDER BY created_at DESC, id DESC LIMIT 1`,
          [workflowId, preview],
          runOf,
        ),
      ),

    steps: (runId) =>
      storeCall("workflowAdmin.steps", () =>
        many(
          pool,
          "SELECT * FROM workflow_step_run WHERE run_id = $1 ORDER BY created_at, id",
          [runId],
          stepOf,
        ),
      ),

    items: (runId) =>
      storeCall("workflowAdmin.items", () =>
        many(
          pool,
          'SELECT * FROM workflow_step_item WHERE run_id = $1 ORDER BY node_key, "index"',
          [runId],
          itemOf,
        ),
      ),

    subjectRuns: (workspaceId, kind, subjectId, limit) =>
      storeCall("workflowAdmin.subjectRuns", () =>
        many(
          pool,
          `SELECT r.*, w.name AS workflow_name FROM workflow_run r JOIN workflow w ON w.id = r.workflow_id
          WHERE r.workspace_id = $1 AND r.subject_kind = $2 AND r.subject_id = $3
            AND r.trigger_type <> 'preview'
          ORDER BY r.created_at DESC, r.id DESC LIMIT $4`,
          [workspaceId, kind, subjectId, limit],
          (row: RunDbRow & { workflow_name: string }): SubjectRun => ({
            ...runOf(row),
            workflowName: row.workflow_name,
          }),
        ),
      ),

    chatSession: (workflowId, userId) =>
      storeCall("workflowAdmin.chatSession", () =>
        one(
          pool,
          "SELECT session_id FROM workflow_chat WHERE workflow_id = $1 AND user_id = $2",
          [workflowId, userId],
          (row: { session_id: string }) => row.session_id,
        ),
      ),

    saveChatSession: (row) =>
      storeCall("workflowAdmin.saveChatSession", async () => {
        await pool.query(
          `INSERT INTO workflow_chat (id, workspace_id, workflow_id, user_id, session_id)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (workflow_id, user_id) DO NOTHING`,
          [row.id, row.workspaceId, row.workflowId, row.userId, row.sessionId],
        );

        return (
          (await one(
            pool,
            "SELECT session_id FROM workflow_chat WHERE workflow_id = $1 AND user_id = $2",
            [row.workflowId, row.userId],
            (found: { session_id: string }) => found.session_id,
          )) ?? row.sessionId
        );
      }),

    replaceChatSession: (workflowId, userId, from, to) =>
      storeCall("workflowAdmin.replaceChatSession", async () => {
        await pool.query(
          `UPDATE workflow_chat SET session_id = $4
          WHERE workflow_id = $1 AND user_id = $2 AND session_id = $3`,
          [workflowId, userId, from, to],
        );

        return (
          (await one(
            pool,
            "SELECT session_id FROM workflow_chat WHERE workflow_id = $1 AND user_id = $2",
            [workflowId, userId],
            (found: { session_id: string }) => found.session_id,
          )) ?? to
        );
      }),
  };
}
