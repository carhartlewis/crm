import { type CodeStorage, CodeStorageError, isUnchangedCommit } from "@comp/core/code-storage";
import type { JsonValue } from "@comp/workflows/json";
import type { SuspendedReason, WorkflowStatusValue } from "@comp/workflows/model";
import type { StoredTrigger } from "@comp/workflows/presets";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import { strongestRole } from "./compliance/context.ts";
import type {
  AdminItem,
  AdminRun,
  AdminStep,
  AdminVersion,
  AdminWorkflow,
  MemberRole,
  SubjectRun,
  WorkflowAdminStore,
} from "./workflow-admin-store.ts";
import { insertDraft, setActive, setDraft } from "./workflow-draft-columns.ts";

/**
 * The admin store on Postgres, with raw SQL over the shared pool, as the engine's store: drafts
 * are edited under `SELECT … FOR UPDATE`, and every write reads `pg_current_xact_id()` inside its
 * transaction so the browser can await it in the shape (ADR 0012).
 */

type Db = Pool | PoolClient;

type Param = string | number | boolean | Date | null | readonly string[];

interface WorkflowDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly owner_kind: string;
  readonly preset_key: string | null;
  readonly preset_version: number | null;
  readonly customized_at: Date | null;
  readonly name: string;
  readonly description: string;
  readonly status: WorkflowStatusValue;
  readonly draft_definition: JsonValue | null;
  readonly draft_revision: number;
  readonly active_version_id: string | null;
  readonly suspended_reason: SuspendedReason | null;
  readonly created_by: string | null;
}

interface VersionDbRow extends QueryResultRow {
  readonly id: string;
  readonly workflow_id: string;
  readonly revision: number;
  readonly definition: JsonValue;
  readonly source: string;
  readonly published_by: string | null;
  readonly note: string | null;
  readonly created_at: Date;
}

interface RunDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly workflow_id: string;
  readonly version_id: string;
  readonly trigger_type: string;
  readonly status: string;
  readonly input: JsonValue | null;
  readonly error: string | null;
  readonly skipped_reason: string | null;
  readonly started_by: string | null;
  readonly subject_kind: string | null;
  readonly subject_id: string | null;
  readonly created_at: Date;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
}

interface StepDbRow extends QueryResultRow {
  readonly node_key: string;
  readonly node_name: string;
  readonly status: string;
  readonly output: JsonValue | null;
  readonly error: string | null;
  readonly would_do: JsonValue | null;
  readonly log: string | null;
  readonly attempt: number;
  readonly resume_at: Date | null;
  readonly resume_state: JsonValue | null;
  readonly eve_session_id: string | null;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
}

interface ItemDbRow extends QueryResultRow {
  readonly node_key: string;
  readonly index: number;
  readonly items: JsonValue;
  readonly status: string;
  readonly output: JsonValue | null;
  readonly error: string | null;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
}

const workflowOf = (row: WorkflowDbRow): AdminWorkflow => ({
  id: row.id,
  workspaceId: row.workspace_id,
  ownerKind: row.owner_kind === "system" ? "system" : "workspace",
  presetKey: row.preset_key,
  presetVersion: row.preset_version,
  customizedAt: row.customized_at,
  name: row.name,
  description: row.description,
  status: row.status,
  draftDefinition: row.draft_definition,
  draftRevision: row.draft_revision,
  activeVersionId: row.active_version_id,
  suspendedReason: row.suspended_reason,
  createdBy: row.created_by,
});

const versionOf = (row: VersionDbRow): AdminVersion => ({
  id: row.id,
  workflowId: row.workflow_id,
  revision: row.revision,
  definition: row.definition,
  source: row.source,
  publishedBy: row.published_by,
  note: row.note,
  createdAt: row.created_at,
});

const runOf = (row: RunDbRow): AdminRun => ({
  id: row.id,
  workspaceId: row.workspace_id,
  workflowId: row.workflow_id,
  versionId: row.version_id,
  triggerType: row.trigger_type,
  status: row.status,
  input: row.input,
  error: row.error,
  skippedReason: row.skipped_reason,
  startedBy: row.started_by,
  subjectKind: row.subject_kind,
  subjectId: row.subject_id,
  createdAt: row.created_at,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

const stepOf = (row: StepDbRow): AdminStep => ({
  nodeKey: row.node_key,
  nodeName: row.node_name,
  status: row.status,
  output: row.output,
  error: row.error,
  wouldDo: row.would_do,
  log: row.log,
  attempt: row.attempt,
  resumeAt: row.resume_at,
  resumeState: row.resume_state,
  eveSessionId: row.eve_session_id,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

const itemOf = (row: ItemDbRow): AdminItem => ({
  nodeKey: row.node_key,
  index: row.index,
  items: row.items,
  status: row.status,
  output: row.output,
  error: row.error,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

const jsonText = (value: JsonValue | null) => (value === null ? null : JSON.stringify(value));

async function one<R extends QueryResultRow, A>(
  db: Db,
  query: string,
  params: readonly Param[],
  map: (row: R) => A,
): Promise<A | null> {
  const [row] = (await db.query<R>(query, [...params])).rows;

  return row ? map(row) : null;
}

async function many<R extends QueryResultRow, A>(
  db: Db,
  query: string,
  params: readonly Param[],
  map: (row: R) => A,
): Promise<A[]> {
  return (await db.query<R>(query, [...params])).rows.map(map);
}

/** Runs `fn` in one transaction and reads its txid inside it. */
async function transact<A>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<A>,
): Promise<{ result: A; txid: number }> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const result = await fn(client);

    const [row] = (
      await client.query<{ txid: string }>("SELECT pg_current_xact_id()::xid::text AS txid")
    ).rows;

    await client.query("COMMIT");

    const txid = Number(row?.txid);

    if (!Number.isSafeInteger(txid)) throw new Error(`Unexpected transaction id: ${row?.txid}`);

    return { result, txid };
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw cause;
  } finally {
    client.release();
  }
}

/** A refusal from inside a transaction: rolled back, then answered. */
class Refused<E> {
  constructor(readonly error: E) {}
}

const LOCK = "SELECT * FROM workflow WHERE id = $1 AND workspace_id = $2 FOR UPDATE";

const INSERT_TRIGGER = `INSERT INTO workflow_trigger (id, workspace_id, workflow_id, type, config, enabled, next_run_at)
  VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`;

export function pgWorkflowAdminStore(
  pool: Pool,
  storage?: Pick<CodeStorage, "provision" | "commit"> | null,
): WorkflowAdminStore {
  async function archive(id: string, stage: string, definition: JsonValue | null, message: string) {
    if (!storage) return;
    const repo = "comp-workflow-" + id;
    await storage.provision(repo);
    const files = { [stage + ".json"]: JSON.stringify(definition, null, 2) };

    try {
      await storage.commit(repo, files, message);
    } catch (error) {
      // A rename, or an undo to the same draft, leaves the file as it is: nothing to archive.
      if (!(error instanceof CodeStorageError && isUnchangedCommit(error))) throw error;
    }
  }

  return {
    connections: (workspaceId) =>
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
    role: async (workspaceId, userId) =>
      one(
        pool,
        'SELECT role FROM "member" WHERE "organizationId" = $1 AND "userId" = $2 LIMIT 1',
        [workspaceId, userId],
        // A comma-separated list, as the compliance API reads it: the strongest role counts.
        (row: { role: string }): MemberRole => strongestRole(row.role),
      ),

    users: async (ids) => {
      if (ids.length === 0) return new Map();

      const rows = await many(
        pool,
        'SELECT id, name, email FROM "user" WHERE id = ANY($1::text[])',
        [[...new Set(ids)]],
        (row: { id: string; name: string; email: string }) =>
          [row.id, { name: row.name, email: row.email }] as const,
      );

      return new Map(rows);
    },

    workflow: (workspaceId, id) =>
      one(
        pool,
        "SELECT * FROM workflow WHERE id = $1 AND workspace_id = $2",
        [id, workspaceId],
        workflowOf,
      ),

    presetWorkflow: (workspaceId, presetKey) =>
      one(
        pool,
        "SELECT * FROM workflow WHERE workspace_id = $1 AND preset_key = $2",
        [workspaceId, presetKey],
        workflowOf,
      ),

    createWorkflow: async (row) => {
      const { result, txid } = await transact(pool, async (client) => {
        const values: unknown[] = [
          row.id,
          row.workspaceId,
          row.name,
          row.description,
          row.createdBy,
        ];

        const draft = insertDraft(values, row.draftDefinition);

        const inserted = await client.query(
          `INSERT INTO workflow (id, workspace_id, owner_kind, name, description, status, created_by, ${draft.columns})
           VALUES ($1, $2, 'workspace', $3, $4, 'draft', $5, ${draft.placeholders})
           ON CONFLICT (id) DO NOTHING`,
          values,
        );

        return (inserted.rowCount ?? 0) > 0;
      });

      return { created: result, txid };
    },

    updateWorkflow: async (workspaceId, id, patch, from) => {
      const { result, txid } = await transact(pool, async (client) => {
        const sets: string[] = ["updated_at = now()"];
        const values: Param[] = [id, workspaceId];

        const add = (column: string, value: Param) => {
          values.push(value);
          sets.push(`${column} = $${values.length}`);
        };

        if (patch.name !== undefined) add("name", patch.name);

        if (patch.description !== undefined) add("description", patch.description);

        if (patch.status !== undefined) add("status", patch.status);

        if (patch.clearSuspension) sets.push("suspended_reason = NULL", "consecutive_failures = 0");

        let where = "id = $1 AND workspace_id = $2";

        if (from) {
          values.push([...from]);
          where += ` AND status = ANY($${values.length}::text[])`;
        }

        const updated = await client.query(
          `UPDATE workflow SET ${sets.join(", ")} WHERE ${where}`,
          values,
        );

        const changed = (updated.rowCount ?? 0) > 0;

        if (changed && patch.deliveries)
          await client.query(
            patch.deliveries.hold
              ? `UPDATE hub_delivery SET status = 'paused'
                  WHERE workspace_id = $1 AND listener = $2 AND status = 'pending'`
              : `UPDATE hub_delivery SET status = 'pending', next_attempt_at = now()
                  WHERE workspace_id = $1 AND listener = $2 AND status = 'paused'`,
            [workspaceId, patch.deliveries.listener],
          );

        return changed;
      });

      return { changed: result, txid };
    },

    editDraft: async (workspaceId, id, checkpoint, keep, decide) => {
      try {
        const { result, txid } = await transact(pool, async (client) => {
          const workflow = await one(client, LOCK, [id, workspaceId], workflowOf);

          if (!workflow) return null;

          const decision = decide(workflow);

          if (!decision.ok) throw new Refused(decision.error);

          await client.query(
            `INSERT INTO workflow_draft_checkpoint (id, workspace_id, workflow_id, definition, label, created_by)
             VALUES ($1, $2, $3, $4::jsonb, $5, $6)`,
            [
              checkpoint.id,
              workspaceId,
              id,
              jsonText(workflow.draftDefinition),
              decision.label,
              checkpoint.createdBy,
            ],
          );
          await client.query(
            `DELETE FROM workflow_draft_checkpoint WHERE workflow_id = $1 AND id NOT IN (
               SELECT id FROM workflow_draft_checkpoint WHERE workflow_id = $1
                ORDER BY created_at DESC, id DESC LIMIT $2)`,
            [id, keep],
          );

          await archive(id, "draft", decision.draft, "Edit workflow draft");
          const rename = decision.rename ?? null;
          const values: unknown[] = [id, rename?.name ?? null, rename?.description ?? null];

          await client.query(
            `UPDATE workflow SET ${setDraft(values, decision.draft)}, name = coalesce($2, name),
                    description = coalesce($3, description), updated_at = now()
              WHERE id = $1`,
            values,
          );

          return true;
        });

        return result ? { ok: true, value: null, txid } : null;
      } catch (cause) {
        if (cause instanceof Refused) return { ok: false, error: cause.error };

        throw cause;
      }
    },

    undoDraft: async (workspaceId, id) => {
      const { result, txid } = await transact(pool, async (client) => {
        const workflow = await one(client, LOCK, [id, workspaceId], workflowOf);

        if (!workflow) return false;

        const checkpoint = await one(
          client,
          `SELECT id, definition FROM workflow_draft_checkpoint WHERE workflow_id = $1
            ORDER BY created_at DESC, id DESC LIMIT 1`,
          [id],
          (row: { id: string; definition: JsonValue | null }) => row,
        );

        if (!checkpoint) return false;

        await archive(id, "draft", checkpoint.definition, "Restore workflow draft");
        await client.query("DELETE FROM workflow_draft_checkpoint WHERE id = $1", [checkpoint.id]);

        const values: unknown[] = [id];

        await client.query(
          `UPDATE workflow SET ${setDraft(values, checkpoint.definition)}, updated_at = now() WHERE id = $1`,
          values,
        );

        return true;
      });

      return result ? { txid } : null;
    },

    publish: async (workspaceId, id, plan) => {
      try {
        const { result, txid } = await transact(pool, async (client) => {
          const workflow = await one(client, LOCK, [id, workspaceId], workflowOf);

          if (!workflow) return null;

          const triggers = await many(
            client,
            "SELECT id, type, config, enabled FROM workflow_trigger WHERE workflow_id = $1",
            [id],
            (row: StoredTrigger) => row,
          );

          const decision = plan(workflow, triggers);

          if (!decision.ok) throw new Refused(decision.error);

          const { version, patch, triggers: sync } = decision.plan;

          await archive(id, "published", version.definition, "Save workflow version " + version.id);

          const revision =
            (await one(
              client,
              "SELECT coalesce(max(revision), 0) + 1 AS next FROM workflow_version WHERE workflow_id = $1",
              [id],
              (row: { next: number }) => Number(row.next),
            )) ?? 1;

          await client.query(
            `INSERT INTO workflow_version (id, workspace_id, workflow_id, revision, definition, source, published_by, note)
             VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)`,
            [
              version.id,
              workspaceId,
              id,
              revision,
              jsonText(version.definition),
              version.source,
              version.publishedBy,
              version.note,
            ],
          );

          const values: unknown[] = [id, patch.status];

          const sets = [
            "status = $2",
            "suspended_reason = NULL",
            "consecutive_failures = 0",
            "updated_at = now()",
            // The draft is compared with the version this statement makes active.
            setActive(values, version.id, version.definition, patch.draftDefinition),
          ];

          const add = (column: string, value: Param) => {
            values.push(value);
            sets.push(`${column} = $${values.length}`);
          };

          if (patch.customizedAt !== undefined) add("customized_at", patch.customizedAt);

          if (patch.presetVersion !== undefined) add("preset_version", patch.presetVersion);

          if (patch.concurrency !== undefined) add("concurrency", patch.concurrency);

          await client.query(`UPDATE workflow SET ${sets.join(", ")} WHERE id = $1`, values);

          for (const entry of sync.enable) {
            // oxlint-disable-next-line no-await-in-loop -- one transaction, in order.
            await client.query(
              "UPDATE workflow_trigger SET enabled = true, next_run_at = $2, updated_at = now() WHERE id = $1",
              [entry.id, entry.nextRunAt],
            );
          }

          if (sync.disable.length > 0)
            await client.query(
              "UPDATE workflow_trigger SET enabled = false, next_run_at = NULL, updated_at = now() WHERE id = ANY($1::text[])",
              [[...sync.disable]],
            );

          for (const trigger of sync.add) {
            // oxlint-disable-next-line no-await-in-loop -- one transaction, in order.
            await client.query(INSERT_TRIGGER, [
              trigger.id,
              trigger.workspaceId,
              trigger.workflowId,
              trigger.type,
              JSON.stringify(trigger.config),
              trigger.enabled,
              trigger.nextRunAt,
            ]);
          }

          return { revision };
        });

        return result ? { ok: true, value: result, txid } : null;
      } catch (cause) {
        if (cause instanceof Refused) return { ok: false, error: cause.error };

        throw cause;
      }
    },

    version: (workflowId, versionId) =>
      one(
        pool,
        "SELECT * FROM workflow_version WHERE id = $1 AND workflow_id = $2",
        [versionId, workflowId],
        versionOf,
      ),

    versions: (workflowId) =>
      many(
        pool,
        "SELECT * FROM workflow_version WHERE workflow_id = $1 AND source <> 'preview' ORDER BY revision DESC",
        [workflowId],
        versionOf,
      ),

    run: (workspaceId, runId) =>
      one(
        pool,
        "SELECT * FROM workflow_run WHERE id = $1 AND workspace_id = $2",
        [runId, workspaceId],
        runOf,
      ),

    latestRun: (workflowId, preview) =>
      one(
        pool,
        `SELECT * FROM workflow_run WHERE workflow_id = $1
            AND (trigger_type = 'preview') = $2
          ORDER BY created_at DESC, id DESC LIMIT 1`,
        [workflowId, preview],
        runOf,
      ),

    steps: (runId) =>
      many(
        pool,
        "SELECT * FROM workflow_step_run WHERE run_id = $1 ORDER BY created_at, id",
        [runId],
        stepOf,
      ),

    items: (runId) =>
      many(
        pool,
        'SELECT * FROM workflow_step_item WHERE run_id = $1 ORDER BY node_key, "index"',
        [runId],
        itemOf,
      ),

    subjectRuns: (workspaceId, kind, subjectId, limit) =>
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

    chatSession: (workflowId, userId) =>
      one(
        pool,
        "SELECT session_id FROM workflow_chat WHERE workflow_id = $1 AND user_id = $2",
        [workflowId, userId],
        (row: { session_id: string }) => row.session_id,
      ),

    saveChatSession: async (row) => {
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
    },

    replaceChatSession: async (workflowId, userId, from, to) => {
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
    },
  };
}
