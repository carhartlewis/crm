import { type CodeStorage, CodeStorageError, isUnchangedCommit } from "@comp/core/code-storage";
import type { JsonValue } from "@comp/workflows/json";
import type { StoredTrigger } from "@comp/workflows/presets";
import type { Pool } from "pg";
import { storeCall } from "../../../platform/failures.ts";
import type { WorkflowAdminStoreService } from "../workflow-admin-store.ts";
import { insertDraft, setActive, setDraft } from "../workflow-draft-columns-pg.ts";
import {
  INSERT_TRIGGER,
  jsonText,
  LOCK,
  many,
  one,
  type Param,
  Refused,
  transact,
  workflowOf,
} from "./sql-pg.ts";

/** The admin store's writes on Postgres: drafts under the row lock, publishing and status, each with its txid. */
export function pgAdminWrites(
  pool: Pool,
  storage?: Pick<CodeStorage, "provision" | "commit"> | null,
): Pick<
  WorkflowAdminStoreService,
  "createWorkflow" | "updateWorkflow" | "editDraft" | "undoDraft" | "publish"
> {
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
    createWorkflow: (row) =>
      storeCall("workflowAdmin.createWorkflow", async () => {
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
      }),

    updateWorkflow: (workspaceId, id, patch, from) =>
      storeCall("workflowAdmin.updateWorkflow", async () => {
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

          if (patch.clearSuspension)
            sets.push("suspended_reason = NULL", "consecutive_failures = 0");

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
      }),

    editDraft: (workspaceId, id, checkpoint, keep, decide) =>
      storeCall("workflowAdmin.editDraft", async () => {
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
      }),

    undoDraft: (workspaceId, id) =>
      storeCall("workflowAdmin.undoDraft", async () => {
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
          await client.query("DELETE FROM workflow_draft_checkpoint WHERE id = $1", [
            checkpoint.id,
          ]);

          const values: unknown[] = [id];

          await client.query(
            `UPDATE workflow SET ${setDraft(values, checkpoint.definition)}, updated_at = now() WHERE id = $1`,
            values,
          );

          return true;
        });

        return result ? { txid } : null;
      }),

    publish: (workspaceId, id, plan) =>
      storeCall("workflowAdmin.publish", async () => {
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

            await archive(
              id,
              "published",
              version.definition,
              "Save workflow version " + version.id,
            );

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
      }),
  };
}
