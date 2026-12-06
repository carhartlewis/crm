import type { Kv } from "@comp/core/kv";
import type { Pool } from "pg";
import { storeCall } from "../../../platform/failures.ts";
import type { WorkflowStoreService } from "../workflow-store.ts";
import { jsonText, one, many, changed, transaction } from "./sql-pg.ts";
import { workflowOf } from "./rows-pg.ts";
import { definitionJson } from "./definition-json.ts";
import { insertDraft, setActive } from "../workflow-draft-columns-pg.ts";
import type { Param } from "./sql-pg.ts";
import type { TriggerDbRow } from "./rows-pg.ts";
import type { JsonValue } from "@comp/workflows/json";

/** Presets on Postgres (spec 5.4, ADR 0057): materializing, updating and archiving system workflows; provisioning marks in Redis. */

const INSERT_VERSION = `INSERT INTO workflow_version (id, workspace_id, workflow_id, revision, definition, source, published_by, note)
  VALUES ($1, $2, $3, $4, $5::jsonb, $6, NULL, $7)`;

/** A preset version that keeps a publisher: a check's locked merge (ADR 0057). */
const INSERT_VERSION_BY = `INSERT INTO workflow_version (id, workspace_id, workflow_id, revision, definition, source, published_by, note)
  VALUES ($1, $2, $3, $4, $5::jsonb, $6, $8, $7)`;

const INSERT_TRIGGER = `INSERT INTO workflow_trigger (id, workspace_id, workflow_id, type, config, enabled, next_run_at)
  VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`;

export function pgPresetStore(
  pool: Pool,
  kv: Pick<Kv, "get" | "set">,
): Pick<
  WorkflowStoreService,
  | "workspaces"
  | "workspacesWithout"
  | "archivePresetWorkflows"
  | "materialize"
  | "outdatedPresetWorkflows"
  | "latestRevision"
  | "triggers"
  | "applyPresetUpdate"
  | "provisionMarked"
  | "markProvisioned"
> {
  return {
    workspaces: () =>
      storeCall("workflows.workspaces", () =>
        many(pool, "SELECT id FROM workspace ORDER BY id", [], (row: { id: string }) => row.id),
      ),

    workspacesWithout: (presetKey) =>
      storeCall("workflows.workspacesWithout", () =>
        many(
          pool,
          `SELECT s.id FROM workspace s
          WHERE NOT EXISTS (
            SELECT 1 FROM workflow w WHERE w.workspace_id = s.id AND w.preset_key = $1)
          ORDER BY s.id`,
          [presetKey],
          (row: { id: string }) => row.id,
        ),
      ),

    archivePresetWorkflows: (presetKeys, workspaceId) =>
      storeCall(
        "workflows.archivePresetWorkflows",
        async () =>
          (
            await pool.query(
              `UPDATE workflow SET status = 'archived', updated_at = now()
            WHERE owner_kind = 'system' AND preset_key = ANY($1::text[]) AND status <> 'archived'
              AND ($2::text IS NULL OR workspace_id = $2)`,
              [[...presetKeys], workspaceId],
            )
          ).rowCount ?? 0,
      ),

    materialize: (plan) =>
      storeCall("workflows.materialize", () =>
        transaction(pool, async (client) => {
          const { workflow, version } = plan;

          const values: Param[] = [
            workflow.id,
            workflow.workspaceId,
            workflow.presetKey,
            workflow.presetVersion,
            workflow.name,
            workflow.description,
            workflow.status,
            workflow.concurrency,
          ];

          const draft = insertDraft(values, definitionJson(workflow.draftDefinition));

          const inserted = await changed(
            client,
            `INSERT INTO workflow (id, workspace_id, owner_kind, preset_key, preset_version, name,
                  description, status, concurrency, ${draft.columns})
           VALUES ($1, $2, 'system', $3, $4, $5, $6, $7, $8, ${draft.placeholders})
           ON CONFLICT (workspace_id, preset_key) DO NOTHING`,
            values,
          );

          if (!inserted) return false;

          const versionDefinition = definitionJson(version.definition);

          await client.query(INSERT_VERSION, [
            version.id,
            version.workspaceId,
            version.workflowId,
            version.revision,
            jsonText(versionDefinition),
            version.source,
            version.note,
          ]);

          const active: Param[] = [workflow.id];

          await client.query(
            `UPDATE workflow SET ${setActive(active, version.id, versionDefinition)} WHERE id = $1`,
            active,
          );

          for (const trigger of plan.triggers) {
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

          return true;
        }),
      ),

    outdatedPresetWorkflows: (presetKey, version) =>
      storeCall("workflows.outdatedPresetWorkflows", () =>
        many(
          pool,
          "SELECT * FROM workflow WHERE preset_key = $1 AND coalesce(preset_version, 0) < $2",
          [presetKey, version],
          workflowOf,
        ),
      ),

    latestRevision: (workflowId) =>
      storeCall(
        "workflows.latestRevision",
        async () =>
          (await one(
            pool,
            "SELECT coalesce(max(revision), 0) AS revision FROM workflow_version WHERE workflow_id = $1",
            [workflowId],
            (row: { revision: number }) => row.revision,
          )) ?? 0,
      ),

    triggers: (workflowId) =>
      storeCall("workflows.triggers", () =>
        many(
          pool,
          "SELECT * FROM workflow_trigger WHERE workflow_id = $1",
          [workflowId],
          (row: TriggerDbRow) => ({
            id: row.id,
            type: row.type,
            config: row.config,
            enabled: row.enabled,
          }),
        ),
      ),

    applyPresetUpdate: (workflowId, fromVersion, plan, options) =>
      storeCall("workflows.applyPresetUpdate", () =>
        transaction(pool, async (client) => {
          // `unchanged`: the draft has no unpublished edits (it is the active version). A check's
          // locked merge also moves a customized copy (ADR 0057).
          const locked = await one(
            client,
            `SELECT w.draft_definition IS NOT DISTINCT FROM v.definition AS unchanged,
                  w.draft_definition, v.definition AS active_definition,
                  v.published_by AS active_published_by
             FROM workflow w LEFT JOIN workflow_version v ON v.id = w.active_version_id
            WHERE w.id = $1 AND ($3 OR w.customized_at IS NULL) AND w.status <> 'archived'
              AND w.preset_version IS NOT DISTINCT FROM $2
            FOR UPDATE OF w`,
            [workflowId, fromVersion, options !== undefined],
            (row: {
              unchanged: boolean;
              draft_definition: JsonValue | null;
              active_definition: JsonValue | null;
              active_published_by: string | null;
            }) => row,
          );

          if (!locked) return false;

          const { version, workflowPatch, triggers } = plan;

          // The next revision under the lock: a preview may have taken the one the plan was made with.
          const revision =
            (await one(
              client,
              "SELECT coalesce(max(revision), 0) + 1 AS revision FROM workflow_version WHERE workflow_id = $1",
              [workflowId],
              (row: { revision: number }) => Number(row.revision),
            )) ?? version.revision;

          const versionDefinition = definitionJson(
            options ? options.merge(locked.active_definition) : version.definition,
          );

          await client.query(INSERT_VERSION_BY, [
            version.id,
            version.workspaceId,
            version.workflowId,
            revision,
            jsonText(versionDefinition),
            version.source,
            version.note,
            options ? locked.active_published_by : null,
          ]);

          const values: Param[] = [
            workflowId,
            workflowPatch.presetVersion,
            workflowPatch.concurrency,
          ];

          // A draft with unpublished edits (it differs from the active version) is kept; a
          // check's draft takes the locked parts and keeps its edits.
          const active = setActive(
            values,
            workflowPatch.activeVersionId,
            versionDefinition,
            options
              ? definitionJson(options.merge(locked.draft_definition))
              : locked.unchanged
                ? definitionJson(workflowPatch.draftDefinition)
                : undefined,
          );

          // A check's name and description follow the preset (nobody can rename one).
          const renamed = options
            ? `, name = $${values.push(options.name)}, description = $${values.push(options.description)}`
            : "";

          await client.query(
            `UPDATE workflow SET ${active}, preset_version = $2, concurrency = $3${renamed},
                  updated_at = now()
            WHERE id = $1`,
            values,
          );

          for (const entry of triggers.enable) {
            // oxlint-disable-next-line no-await-in-loop -- one transaction, in order.
            await client.query(
              "UPDATE workflow_trigger SET enabled = true, next_run_at = $2, updated_at = now() WHERE id = $1",
              [entry.id, entry.nextRunAt],
            );
          }

          if (triggers.disable.length > 0) {
            await client.query(
              "UPDATE workflow_trigger SET enabled = false, next_run_at = NULL, updated_at = now() WHERE id = ANY($1::text[])",
              [[...triggers.disable]],
            );
          }

          for (const trigger of triggers.add) {
            // oxlint-disable-next-line no-await-in-loop -- as above.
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

          return true;
        }),
      ),

    provisionMarked: (mark) =>
      storeCall("workflows.provisionMarked", async () => (await kv.get(mark)) !== null),

    markProvisioned: (mark, seconds) =>
      storeCall("workflows.markProvisioned", () => kv.set(mark, "1", seconds)),
  };
}
