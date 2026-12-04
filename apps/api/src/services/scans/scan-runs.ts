import type { ScanTrigger } from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { checkPresetKey, SCAN_CHECK_ID, type ScanSummary } from "@comp/workflows/checks";
import { BUILTIN_STEP_KEY, builtinStepOf, decodeDefinition } from "@comp/workflows/definition";
import type { DbTx } from "../txid.ts";

/**
 * The runs of the scan check (ADR 0057, spec 10.2): each vendor scan is one run of the workspace's
 * `check:vendor-scans` workflow, driven by the scans (`driver = 'scans'`) and found again by its
 * request key `scan:<scanId>`. Every function runs in the scan's own transaction, so a scan and
 * its run move together. A workspace whose check is not made yet scans without a run.
 */

const TEXT = "pg/text@1";

/** What Scan now says while the scan check is paused. */
export const SCANS_PAUSED_MESSAGE = "Vendor scans are paused in Workflows.";

export const SCAN_CHECK_KEY = checkPresetKey(SCAN_CHECK_ID);

/** The request key that ties a scan to its run. */
export const scanRequestKey = (scanId: string) => `scan:${scanId}`;

/** The workspace's scan check, not archived: its status and active version. */
export async function scanCheckIn(tx: DbTx, workspaceId: string) {
  const rows = await tx.query(
    tx.raw.sql`SELECT w.id, w.status, w.active_version_id, v.definition::text AS definition,
             v.published_by
        FROM workflow w LEFT JOIN workflow_version v ON v.id = w.active_version_id
       WHERE w.workspace_id = ${workspaceId} AND w.preset_key = ${SCAN_CHECK_KEY}
         AND w.owner_kind = 'system' AND w.status <> 'archived'
       LIMIT 1`
      .returnsRow({
        id: TEXT,
        status: TEXT,
        active_version_id: TEXT,
        definition: TEXT,
        published_by: TEXT,
      })
      .build(),
  );

  return [...rows][0] ?? null;
}

/**
 * In the transaction that inserted the scan: its run, `queued`, with one step row per node of
 * the check's active version. `schedule` from the tick; `manual` (with the member) for Scan now
 * and a new connection.
 */
export async function insertScanRun(
  tx: DbTx,
  input: {
    readonly scanId: string;
    readonly workspaceId: string;
    readonly vendorId: string;
    readonly trigger: ScanTrigger;
    readonly startedBy: string | null;
    readonly now: Date;
  },
) {
  const check = await scanCheckIn(tx, input.workspaceId);

  if (!check?.active_version_id || !check.definition) return null;

  const decoded = decodeDefinition(JSON.parse(check.definition));

  if (!decoded.ok || !builtinStepOf(decoded.definition)) return null;

  const runId = createId(ID_PREFIXES.workflow_run);
  const schedule = input.trigger === "schedule";
  const at = input.now.toISOString();

  const inserted = await tx.query(
    tx.raw.sql`INSERT INTO workflow_run (id, workspace_id, workflow_id, version_id, trigger_type,
          scheduled_slot, request_key, input, subject_kind, subject_id, started_by, acts_as,
          driver, created_at)
        VALUES (${runId}, ${input.workspaceId}, ${check.id}, ${check.active_version_id},
          ${schedule ? "schedule" : "manual"},
          CASE WHEN ${schedule} THEN ${at}::timestamptz END,
          ${scanRequestKey(input.scanId)}, '{}'::jsonb, 'vendor', ${input.vendorId},
          NULLIF(${schedule ? "" : (input.startedBy ?? "")}, ''),
          NULLIF(${check.published_by ?? input.startedBy ?? ""}, ''),
          'scans', ${at}::timestamptz)
        ON CONFLICT DO NOTHING
        RETURNING id`
      .returnsRow({ id: TEXT })
      .build(),
  );

  if ([...inserted].length === 0) return null;

  for (const node of decoded.definition.nodes) {
    // oxlint-disable-next-line no-await-in-loop -- a few steps, in the same transaction.
    await tx.execute(
      tx.raw.sql`INSERT INTO workflow_step_run (id, workspace_id, run_id, node_key, node_name)
          VALUES (${createId(ID_PREFIXES.workflow_step_run)}, ${input.workspaceId}, ${runId},
            ${node.key}, ${node.name})
          ON CONFLICT DO NOTHING`
        .affectedCount()
        .build(),
    );
  }

  return runId;
}

/** A claimed scan: its run and built-in step run. */
export async function startScanRun(tx: DbTx, scanId: string, now: Date) {
  const at = now.toISOString();

  await tx.execute(
    tx.raw.sql`WITH run AS (
        UPDATE workflow_run r SET status = 'running', started_at = ${at}::timestamptz
          FROM vendor_scan s JOIN workflow w
            ON w.workspace_id = s.workspace_id AND w.preset_key = ${SCAN_CHECK_KEY}
         WHERE s.id = ${scanId} AND r.workflow_id = w.id
           AND r.request_key = ${scanRequestKey(scanId)} AND r.driver = 'scans'
        RETURNING r.id
      )
      UPDATE workflow_step_run st
         SET status = 'running', attempt = 1, started_at = ${at}::timestamptz
        FROM run WHERE st.run_id = run.id AND st.node_key = ${BUILTIN_STEP_KEY}`
      .affectedCount()
      .build(),
  );
}

/**
 * The import committed: the built-in step succeeds with the scan's summary, and the run ends, or
 * goes to the engine (`queued`, driver `engine`) when the version has added steps. While the
 * workflow is suspended the added steps are skipped. The engine's reaper queues a handed-off run.
 */
export async function finishScanRun(tx: DbTx, summary: ScanSummary) {
  const output = JSON.stringify({ summary });

  await tx.execute(
    tx.raw.sql`WITH runs AS (
        SELECT r.id, w.suspended_reason IS NOT NULL AS suspended,
               EXISTS (SELECT 1 FROM workflow_step_run a
                        WHERE a.run_id = r.id AND a.node_key <> ${BUILTIN_STEP_KEY}) AS added
          FROM workflow_run r
          JOIN workflow w ON w.id = r.workflow_id
          JOIN vendor_scan s ON s.workspace_id = w.workspace_id
         WHERE s.id = ${summary.scanId} AND w.preset_key = ${SCAN_CHECK_KEY}
           AND r.request_key = ${scanRequestKey(summary.scanId)} AND r.driver = 'scans'
      ), step AS (
        UPDATE workflow_step_run st
           SET status = 'succeeded', output = ${output}::jsonb, error = NULL, finished_at = now()
          FROM runs WHERE st.run_id = runs.id AND st.node_key = ${BUILTIN_STEP_KEY}
      ), skipped AS (
        UPDATE workflow_step_run st SET status = 'skipped'
          FROM runs
         WHERE st.run_id = runs.id AND st.node_key <> ${BUILTIN_STEP_KEY}
           AND runs.added AND runs.suspended AND st.status = 'pending'
      )
      UPDATE workflow_run r
         SET status = CASE WHEN runs.added AND NOT runs.suspended THEN 'queued' ELSE 'succeeded' END,
             driver = CASE WHEN runs.added AND NOT runs.suspended THEN 'engine' ELSE 'scans' END,
             skipped_reason = CASE WHEN runs.added AND runs.suspended THEN 'suspended'
                                   ELSE r.skipped_reason END,
             finished_at = CASE WHEN runs.added AND NOT runs.suspended THEN NULL ELSE now() END
        FROM runs WHERE r.id = runs.id`
      .affectedCount()
      .build(),
  );
}

/** A failed scan fails its run with the scan's code. */
export async function failScanRun(tx: DbTx, scanId: string, code: string, error: string) {
  const text = `${code}: ${error}`.slice(0, 300);

  await tx.execute(
    tx.raw.sql`WITH run AS (
        UPDATE workflow_run r SET status = 'failed', error = ${text}, finished_at = now()
          FROM vendor_scan s JOIN workflow w
            ON w.workspace_id = s.workspace_id AND w.preset_key = ${SCAN_CHECK_KEY}
         WHERE s.id = ${scanId} AND r.workflow_id = w.id
           AND r.request_key = ${scanRequestKey(scanId)} AND r.driver = 'scans'
        RETURNING r.id
      )
      UPDATE workflow_step_run st
         SET status = 'failed', error = ${text}, finished_at = now()
        FROM run WHERE st.run_id = run.id AND st.node_key = ${BUILTIN_STEP_KEY}`
      .affectedCount()
      .build(),
  );
}
