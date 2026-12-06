import type { Pool } from "pg";
import { storeCall } from "../../../platform/failures.ts";
import type { WorkflowStoreService } from "../workflow-store.ts";
import {
  createdFrom,
  LIVE,
  jsonText,
  setClause,
  one,
  many,
  changed,
  transaction,
  insertRunRows,
  workflowsWithVersions,
  listeningFrom,
} from "./sql-pg.ts";
import { workflowOf, versionOf, triggerOf, runOf, createdOf } from "./rows-pg.ts";
import { definitionJson } from "./definition-json.ts";

/** Events, schedules, retention and runs on Postgres (spec 5, 7). */

/**
 * One retention batch ($1 cutoff, $2 cursor, $3 scan window, $4 delete limit). It reads the next
 * window of finished runs in finish order through `workflow_run_finished`, so the runs it keeps
 * (each record's newest run of a workflow, previews aside) cost one window, not a walk of every
 * kept run. It deletes up to the limit of the rest (steps and items cascade), skipping rows a
 * concurrent reaper holds, and returns where the next batch goes on: the last row read, or the
 * last row deleted when deletable rows were left over, or null once it reached the cutoff.
 *
 * Every terminal status write sets `finished_at` (the engine's `finish`, `failRun` and
 * `cancelRun`; nothing else writes runs), so the scan needs no pass for runs without one.
 *
 * The cursor is strict (`>`), so rows that share the boundary's exact finish time with the rest
 * left behind wait for the next pass: late by one pass, which retention allows.
 */
const PRUNE_RUNS = `WITH scanned AS MATERIALIZED (
    SELECT r.id, r.workspace_id, r.workflow_id, r.subject_kind, r.subject_id, r.trigger_type,
           r.created_at, r.finished_at
      FROM workflow_run r
     WHERE r.status IN ('succeeded', 'failed', 'canceled')
       AND r.finished_at < $1 AND r.finished_at > $2::timestamptz
     ORDER BY r.finished_at
     LIMIT $3
  ), candidates AS MATERIALIZED (
    SELECT s.id, s.finished_at FROM scanned s
     WHERE s.subject_id IS NULL OR s.trigger_type = 'preview' OR EXISTS (
       SELECT 1 FROM workflow_run newer
        WHERE newer.workspace_id = s.workspace_id AND newer.subject_kind = s.subject_kind
          AND newer.subject_id = s.subject_id AND newer.workflow_id = s.workflow_id
          AND newer.trigger_type <> 'preview'
          AND (newer.created_at, newer.id) > (s.created_at, s.id))
  ), doomed AS MATERIALIZED (
    SELECT c.id, c.finished_at FROM candidates c ORDER BY c.finished_at LIMIT $4
  ), locked AS (
    SELECT r.id FROM workflow_run r
     WHERE r.id = ANY(ARRAY(SELECT id FROM doomed))
       AND r.status IN ('succeeded', 'failed', 'canceled')
       FOR UPDATE SKIP LOCKED
  ), deleted AS (
    DELETE FROM workflow_run WHERE id = ANY(ARRAY(SELECT id FROM locked)) RETURNING 1
  )
  SELECT (SELECT count(*) FROM deleted)::int AS deleted,
         (SELECT count(*) FROM scanned)::int AS scanned,
         (CASE
            WHEN (SELECT count(*) FROM candidates) > $4 THEN (SELECT max(finished_at) FROM doomed)
            WHEN (SELECT count(*) FROM scanned) < $3 THEN NULL
            ELSE (SELECT max(finished_at) FROM scanned)
          END)::text AS cursor`;

export function pgRunStore(
  pool: Pool,
  newEventId: () => string,
): Pick<
  WorkflowStoreService,
  | "recordEvents"
  | "claimSchedules"
  | "pruneRuns"
  | "prunePreviewVersions"
  | "insertRun"
  | "run"
  | "claimRun"
  | "updateRun"
  | "workflow"
  | "version"
  | "insertPreviewVersion"
> {
  return {
    recordEvents: (events) =>
      storeCall("workflows.recordEvents", async () => {
        if (events.length === 0) return;

        await pool.query(
          `INSERT INTO workflow_event (id, workspace_id, type, subject_id, actor_user_id)
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[])`,
          [
            events.map(() => newEventId()),
            events.map((event) => event.workspaceId),
            events.map((event) => event.type),
            events.map((event) => event.subjectId),
            events.map((event) => event.actorUserId),
          ],
        );
      }),

    claimSchedules: (at, limit, plan) =>
      storeCall("workflows.claimSchedules", () =>
        transaction(pool, async (client) => {
          const triggers = await many(
            client,
            `SELECT * FROM workflow_trigger
            WHERE enabled AND type = 'schedule' AND next_run_at <= $1
            ORDER BY next_run_at
            LIMIT $2
            FOR UPDATE SKIP LOCKED`,
            [at, limit],
            triggerOf,
          );

          const { workflows, versions } = await workflowsWithVersions(
            client,
            triggers.map((trigger) => trigger.workflowId),
          );

          const plans = listeningFrom(triggers, workflows, versions).map(
            ({ trigger, workflow, version }) => {
              const { run, nextRunAt } = plan(trigger, workflow, version);

              return { trigger, run, nextRunAt };
            },
          );

          if (plans.length === 0) return [];

          const runs = await insertRunRows(
            client,
            plans.flatMap(({ run }) => (run ? [run] : [])),
          );

          await client.query(
            `UPDATE workflow_trigger AS t SET next_run_at = due.next_run_at, updated_at = now()
             FROM unnest($1::text[], $2::timestamptz[]) AS due(id, next_run_at)
            WHERE t.id = due.id`,
            [
              plans.map(({ trigger }) => trigger.id),
              plans.map(({ nextRunAt }) => nextRunAt?.toISOString() ?? null),
            ],
          );

          return runs.map(createdFrom);
        }),
      ),

    pruneRuns: (before, after, limit, window) =>
      storeCall(
        "workflows.pruneRuns",
        async () =>
          (await one(
            pool,
            PRUNE_RUNS,
            [before, after ?? "-infinity", window, limit],
            (row: { deleted: number; scanned: number; cursor: string | null }) => row,
          )) ?? { deleted: 0, scanned: 0, cursor: null },
      ),

    prunePreviewVersions: (before, limit) =>
      storeCall(
        "workflows.prunePreviewVersions",
        async () =>
          (
            await pool.query(
              `WITH doomed AS (
             SELECT v.id FROM workflow_version v
              WHERE v.source = 'preview' AND v.created_at < $1
                AND NOT EXISTS (SELECT 1 FROM workflow w WHERE w.active_version_id = v.id)
                AND NOT EXISTS (
                  SELECT 1 FROM workflow_run r WHERE r.version_id = v.id AND r.status IN ${LIVE})
              ORDER BY v.created_at
              LIMIT $2
              FOR UPDATE OF v SKIP LOCKED)
           DELETE FROM workflow_version WHERE id = ANY(ARRAY(SELECT id FROM doomed))`,
              [before, limit],
            )
          ).rowCount ?? 0,
      ),

    insertRun: (run) =>
      storeCall("workflows.insertRun", async () => {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          // oxlint-disable-next-line no-await-in-loop -- try the insert, then read the holder.
          const [created] = await insertRunRows(pool, [run]);

          if (created) return { kind: "created", run: created };

          // oxlint-disable-next-line no-await-in-loop -- as above.
          const existing = await one(
            pool,
            `SELECT id, workspace_id, workflow_id, event_id FROM workflow_run
            WHERE workflow_id = $1
              AND ((request_key IS NOT NULL AND request_key = $2)
                OR (dedupe_key IS NOT NULL AND dedupe_key = $3 AND status IN ${LIVE}))
            ORDER BY created_at
            LIMIT 1`,
            [run.workflowId, run.requestKey, run.dedupeKey],
            createdOf,
          );

          if (existing) return { kind: "existing", run: existing };
        }

        throw new Error("The run could not be inserted.");
      }),

    run: (runId) =>
      storeCall("workflows.run", () =>
        one(pool, "SELECT * FROM workflow_run WHERE id = $1", [runId], runOf),
      ),

    claimRun: (runId) =>
      storeCall("workflows.claimRun", () =>
        one(
          pool,
          `WITH before AS (SELECT * FROM workflow_run WHERE id = $1 FOR UPDATE)
         UPDATE workflow_run AS run SET status = 'running'
           FROM before
          WHERE run.id = before.id AND before.status IN ('queued', 'waiting')
            AND before.driver = 'engine'
         RETURNING before.*`,
          [runId],
          runOf,
        ),
      ),

    updateRun: (runId, patch, from) =>
      storeCall("workflows.updateRun", async () => {
        const set = setClause(patch, 3);

        return set.sql
          ? changed(
              pool,
              `UPDATE workflow_run SET ${set.sql} WHERE id = $1 AND status = ANY($2::text[])`,
              [runId, [...from], ...set.values],
            )
          : false;
      }),

    workflow: (workflowId) =>
      storeCall("workflows.workflow", () =>
        one(pool, "SELECT * FROM workflow WHERE id = $1", [workflowId], workflowOf),
      ),

    version: (versionId) =>
      storeCall("workflows.version", () =>
        one(pool, "SELECT * FROM workflow_version WHERE id = $1", [versionId], versionOf),
      ),

    insertPreviewVersion: (workflow, definition, startedBy, versionId) =>
      storeCall("workflows.insertPreviewVersion", () =>
        transaction(pool, async (client) => {
          // The workflow row's lock makes two previews take turns for the next revision.
          await client.query("SELECT 1 FROM workflow WHERE id = $1 FOR UPDATE", [workflow.id]);

          const version = await one(
            client,
            `INSERT INTO workflow_version (id, workspace_id, workflow_id, revision, definition, source, published_by)
           SELECT $1, $2, $3, coalesce(max(revision), 0) + 1, $4::jsonb, 'preview', $5
             FROM workflow_version WHERE workflow_id = $3
           RETURNING *`,
            [
              versionId,
              workflow.workspaceId,
              workflow.id,
              jsonText(definitionJson(definition)),
              startedBy,
            ],
            versionOf,
          );

          if (!version) throw new Error("The preview version could not be saved.");

          return version;
        }),
      ),
  };
}
