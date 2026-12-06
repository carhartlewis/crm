/** Delivery on Postgres (ADR 0054, spec 8.1, 8.7, 10.2): claims, done marks and releases. */
import { BUILTIN_STEP_KEY } from "@comp/workflows/definition";
import type { JsonValue } from "@comp/workflows/json";
import type { Pool } from "pg";
import type { DbTx } from "../../../platform/txid.ts";
import { many, transaction } from "../../workflows/workflow-store-pg.ts";
import type { ClaimedDelivery, DeliveryClaim, DeliveryKey, DeliveryRelease } from "../hub-store.ts";
import { checkKey, lockKey, type OpenDeliveryDbRow } from "./rows-pg.ts";

/** `HubStore.claimDeliveries`: the claim transaction under the key's advisory lock. */
export const claimDeliveries = (
  pool: Pool,
  key: DeliveryKey,
  limit: number,
  at: Date,
  lease: Date,
): Promise<DeliveryClaim> =>
  transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [lockKey(key)]);

    const params = [key.listener, key.workspaceId, key.subjectKey] as const;

    // A paused check holds its rows (ADR 0057): read under the key's lock, so a pause that
    // committed after dispatch never lets a row run. `FOR SHARE` waits for an open pause or
    // resume, so the status is the committed one and the resume's `paused -> pending` sees
    // the rows this claim pauses.
    const check = await client.query<{ status: string }>(
      `SELECT status FROM workflow
            WHERE workspace_id = $1 AND preset_key = $2 AND owner_kind = 'system'
            ORDER BY id
            FOR SHARE`,
      [key.workspaceId, checkKey(key.listener)],
    );

    if (check.rows.some((row) => row.status === "paused")) {
      await client.query(
        `UPDATE hub_delivery SET status = 'paused'
              WHERE listener = $1 AND workspace_id = $2 AND subject_key = $3
                AND status = 'pending'`,
        [...params],
      );

      return { kind: "idle", nextAt: null };
    }

    const busy = await client.query(
      `SELECT 1 FROM hub_delivery
            WHERE listener = $1 AND workspace_id = $2 AND subject_key = $3
              AND status = 'running' AND leased_until > $4
            LIMIT 1`,
      [...params, at],
    );

    if ((busy.rowCount ?? 0) > 0) return { kind: "busy" };

    const open = await many(
      client,
      `SELECT d.id, d.status, d.attempts, d.next_attempt_at, d.leased_until, d.event_id,
                  d.workspace_id, d.run_id, e.type, e.subject_id, e.actor_user_id, e.occurred_at,
                  e.payload, e.depth
             FROM hub_delivery d LEFT JOIN workflow_event e ON e.id = d.event_id
            WHERE d.listener = $1 AND d.workspace_id = $2 AND d.subject_key = $3
              AND d.status IN ('pending', 'running')
            ORDER BY d.created_at, e.occurred_at, d.id
            LIMIT $4`,
      [...params, limit],
      (row: OpenDeliveryDbRow) => row,
    );

    const taken: OpenDeliveryDbRow[] = [];

    for (const row of open) {
      // A row in backoff blocks every later row of its key.
      if (row.status === "pending" && row.next_attempt_at.getTime() > at.getTime()) {
        if (taken.length === 0) return { kind: "idle", nextAt: row.next_attempt_at };

        break;
      }

      taken.push(row);
    }

    if (taken.length === 0) return { kind: "idle", nextAt: null };

    // Only rows still as the select saw them: a worker whose lease ran out may have marked
    // one done since (`completeDeliveries` takes no key lock), and it must not run twice.
    const updated = await client.query<{ id: string }>(
      `UPDATE hub_delivery SET status = 'running', leased_until = $2, attempts = attempts + 1
            WHERE id = ANY($1::text[])
              AND (status = 'pending' OR (status = 'running' AND leased_until <= $3))
            RETURNING id`,
      [taken.map((row) => row.id), lease, at],
    );

    const claimed = new Set(updated.rows.map((row) => row.id));
    const handed = taken.filter((row) => claimed.has(row.id));

    if (handed.length === 0) return { kind: "idle", nextAt: null };

    // Their runs and built-in steps run too (spec 10.2).
    const running = handed.filter((row) => row.run_id !== null);

    if (running.length > 0)
      await client.query(
        `WITH r AS (
               SELECT * FROM unnest($1::text[], $2::int[]) AS r(run_id, attempt)
             ), run AS (
               UPDATE workflow_run w
                  SET status = 'running', started_at = coalesce(w.started_at, $3), error = NULL
                 FROM r
                WHERE w.id = r.run_id AND w.driver = 'hub'
               RETURNING w.id
             )
             UPDATE workflow_step_run s
                SET status = 'running', attempt = r.attempt,
                    started_at = coalesce(s.started_at, $3), resume_at = NULL, error = NULL
               FROM r JOIN run ON run.id = r.run_id
              WHERE s.run_id = r.run_id AND s.node_key = $4`,
        [
          running.map((row) => row.run_id),
          running.map((row) => row.attempts + 1),
          at,
          BUILTIN_STEP_KEY,
        ],
      );

    const rows: ClaimedDelivery[] = handed.map((row) => ({
      id: row.id,
      runId: row.run_id,
      attempts: row.attempts + 1,
      event: {
        id: row.event_id,
        workspaceId: row.workspace_id,
        // A pruned event decodes as an unknown type, and its delivery fails with `invalid`.
        type: row.type ?? "",
        subjectId: row.subject_id,
        actorUserId: row.actor_user_id,
        occurredAt: row.occurred_at ?? at,
        payload: row.payload,
        depth: row.depth ?? 0,
      },
    }));

    return { kind: "claimed", lease, rows };
  });

/**
 * Marks the rows `done` in the delivery's transaction, while they still hold `lease`. False when
 * a row lost it: the transaction must roll back.
 */
export async function markDone(tx: DbTx, ids: readonly string[], lease: Date) {
  const marked = await tx.query(
    tx.raw.sql`UPDATE hub_delivery
         SET status = 'done', finished_at = now(), leased_until = NULL,
             error_code = NULL, error = NULL
       WHERE id IN (SELECT json_array_elements_text(${JSON.stringify(ids)}::json))
         AND status = 'running' AND leased_until = ${lease.toISOString()}::timestamptz
       RETURNING id`
      .returnsRow({ id: "pg/text@1" })
      .build(),
  );

  return [...marked].length === ids.length;
}

/**
 * In a delivery batch's transaction (spec 10.2): each row's run gets its built-in step
 * `succeeded` with the batch's output, then `succeeded`, or `queued` for the engine when its
 * version has added steps. While the workflow is suspended the added steps are skipped and the
 * run ends. The runs handed to the engine.
 */
export async function finishCheckRuns(tx: DbTx, ids: readonly string[], output: JsonValue) {
  const handed = await tx.query(
    tx.raw.sql`WITH runs AS (
        SELECT r.id, w.suspended_reason IS NOT NULL AS suspended,
               EXISTS (SELECT 1 FROM workflow_step_run a
                        WHERE a.run_id = r.id AND a.node_key <> ${BUILTIN_STEP_KEY}) AS added
          FROM workflow_run r JOIN workflow w ON w.id = r.workflow_id
         WHERE r.driver = 'hub' AND r.id IN (
           SELECT run_id FROM hub_delivery
            WHERE id IN (SELECT json_array_elements_text(${JSON.stringify(ids)}::json)))
      ), step AS (
        UPDATE workflow_step_run s
           SET status = 'succeeded', output = ${JSON.stringify(output ?? null)}::jsonb,
               error = NULL, resume_at = NULL, finished_at = now()
          FROM runs
         WHERE s.run_id = runs.id AND s.node_key = ${BUILTIN_STEP_KEY}
        RETURNING s.id
      ), skipped AS (
        UPDATE workflow_step_run s SET status = 'skipped'
          FROM runs
         WHERE s.run_id = runs.id AND s.node_key <> ${BUILTIN_STEP_KEY}
           AND runs.added AND runs.suspended AND s.status = 'pending'
        RETURNING s.id
      ), finished AS (
        UPDATE workflow_run r
           SET status = CASE WHEN runs.added AND NOT runs.suspended THEN 'queued'
                             ELSE 'succeeded' END,
               driver = CASE WHEN runs.added AND NOT runs.suspended THEN 'engine' ELSE 'hub' END,
               skipped_reason = CASE WHEN runs.added AND runs.suspended THEN 'suspended'
                                     ELSE r.skipped_reason END,
               error = NULL,
               finished_at = CASE WHEN runs.added AND NOT runs.suspended THEN NULL ELSE now() END
          FROM runs
         WHERE r.id = runs.id
        RETURNING r.id, r.driver
      )
      SELECT id FROM finished WHERE driver = 'engine'`
      .returnsRow({ id: "pg/text@1" })
      .build(),
  );

  return [...handed].map((row) => row.id);
}

/** `HubStore.releaseDeliveries`: the rows, then their runs and built-in steps. */
export async function releaseDeliveries(
  pool: Pool,
  lease: Date,
  releases: readonly DeliveryRelease[],
) {
  if (releases.length === 0) return;

  // One statement: the rows, then their runs and built-in steps (spec 10.2).
  await pool.query(
    `WITH r AS (
           SELECT * FROM unnest($1::text[], $2::text[], $3::int[], $4::timestamptz[], $5::text[],
                  $6::text[], $8::text[], $9::text[])
             AS r(id, status, attempts, next_attempt_at, error_code, error, run_status, run_error)
         ), d AS (
           UPDATE hub_delivery AS d
              SET status = r.status, attempts = r.attempts, next_attempt_at = r.next_attempt_at,
                  leased_until = NULL, error_code = r.error_code, error = r.error,
                  finished_at = CASE WHEN r.status = 'failed' THEN now() END
             FROM r
            WHERE d.id = r.id AND d.status = 'running' AND d.leased_until = $7
           RETURNING d.run_id, r.run_status, r.run_error, r.next_attempt_at
         ), run AS (
           UPDATE workflow_run w
              SET status = d.run_status, error = d.run_error,
                  finished_at = CASE WHEN d.run_status = 'failed' THEN now() END
             FROM d
            WHERE w.id = d.run_id AND w.driver = 'hub'
           RETURNING w.id
         )
         UPDATE workflow_step_run s
            SET status = CASE d.run_status WHEN 'waiting' THEN 'waiting'
                              WHEN 'queued' THEN 'pending' ELSE 'failed' END,
                resume_at = CASE WHEN d.run_status = 'waiting' THEN d.next_attempt_at END,
                error = CASE WHEN d.run_status = 'failed' THEN d.run_error END,
                finished_at = CASE WHEN d.run_status = 'failed' THEN now() END
           FROM d JOIN run ON run.id = d.run_id
          WHERE s.run_id = d.run_id AND s.node_key = $10`,
    [
      releases.map((release) => release.id),
      releases.map((release) => release.status),
      releases.map((release) => release.attempts),
      releases.map((release) => release.nextAttemptAt.toISOString()),
      releases.map((release) => release.errorCode),
      releases.map((release) => release.error),
      lease,
      releases.map((release) => release.run.status),
      releases.map((release) => release.run.error),
      BUILTIN_STEP_KEY,
    ],
  );
}

/** `HubStore.nextAttempt`. */
export async function nextAttempt(pool: Pool, key: DeliveryKey) {
  const [row] = await many(
    pool,
    `SELECT min(next_attempt_at) AS at FROM hub_delivery
          WHERE listener = $1 AND workspace_id = $2 AND subject_key = $3 AND status = 'pending'`,
    [key.listener, key.workspaceId, key.subjectKey],
    (found: { at: Date | null }) => found.at,
  );

  return row ?? null;
}
