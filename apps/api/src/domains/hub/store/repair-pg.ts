/** Repair and reconcile on Postgres (ADR 0054, spec 8.5, 8.7, 8.8). */
import { BUILTIN_STEP_KEY } from "@comp/workflows/definition";
import type { Pool } from "pg";
import type { DbTx } from "../../../platform/txid.ts";
import { many } from "../../workflows/workflow-store-pg.ts";
import type { ListenerVersion, Pruned, RedriveFilter, StaleListenerState } from "../hub-store.ts";
import { checkKey, count, keyOf } from "./rows-pg.ts";

/** Rows one prune statement deletes, so its locks stay short. */
const PRUNE_BATCH = 5000;

/** `HubStore.expireLeases`. */
export const expireLeases = (pool: Pool, at: Date) =>
  count(
    pool,
    `WITH d AS (
           UPDATE hub_delivery SET status = 'pending', leased_until = NULL, next_attempt_at = $1
            WHERE status = 'running' AND leased_until <= $1
           RETURNING run_id
         ), run AS (
           UPDATE workflow_run w SET status = 'queued'
             FROM d WHERE w.id = d.run_id AND w.driver = 'hub' AND w.status = 'running'
           RETURNING w.id
         ), step AS (
           UPDATE workflow_step_run s SET status = 'pending'
             FROM run WHERE s.run_id = run.id AND s.node_key = $2 AND s.status = 'running'
         )
         SELECT 1 FROM d`,
    [at, BUILTIN_STEP_KEY],
  );

/** `HubStore.unpauseDeliveries`. */
export const unpauseDeliveries = (pool: Pool, at: Date) =>
  count(
    pool,
    `WITH d AS (
           UPDATE hub_delivery d SET status = 'pending', next_attempt_at = $1
            WHERE d.status = 'paused'
              AND NOT EXISTS (
                SELECT 1 FROM workflow f
                 WHERE f.workspace_id = d.workspace_id AND f.preset_key = 'check:' || d.listener
                   AND f.owner_kind = 'system' AND f.status = 'paused')
           RETURNING 1
         )
         SELECT 1 FROM d`,
    [at],
  );

/** `HubStore.failUnknownListeners`. */
export const failUnknownListeners = (pool: Pool, known: readonly string[], at: Date) =>
  count(
    pool,
    `WITH d AS (
           UPDATE hub_delivery
              SET status = 'failed', leased_until = NULL, error_code = 'unknown_listener',
                  error = left('No listener ' || listener, 300), finished_at = $2
            WHERE status IN ('pending', 'running', 'paused') AND NOT (listener = ANY($1::text[]))
           RETURNING run_id, error
         ), run AS (
           UPDATE workflow_run w SET status = 'failed', error = d.error, finished_at = $2
             FROM d WHERE w.id = d.run_id AND w.driver = 'hub'
         )
         SELECT 1 FROM d`,
    [[...known], at],
  );

/** `HubStore.dueKeys`. */
export const dueKeys = (pool: Pool, at: Date, limit: number) =>
  many(
    pool,
    `SELECT listener, workspace_id, subject_key FROM hub_delivery
          WHERE status = 'pending' AND next_attempt_at <= $1
          GROUP BY listener, workspace_id, subject_key
          ORDER BY min(next_attempt_at)
          LIMIT $2`,
    [at, limit],
    keyOf,
  );

/** `HubStore.prune`. */
export async function prune(
  pool: Pool,
  doneBefore: Date,
  failedBefore: Date,
  eventsBefore: Date,
): Promise<Pruned> {
  // Done rows go with their succeeded hub runs (ADR 0057); a run the engine took over
  // keeps the engine's retention.
  const [pruned] = await many(
    pool,
    `WITH d AS (
           DELETE FROM hub_delivery WHERE id IN (
             SELECT id FROM hub_delivery
              WHERE (status = 'done' AND finished_at < $1)
                 OR (status = 'failed' AND finished_at < $2)
              LIMIT $3)
           RETURNING run_id, status
         ), run AS (
           DELETE FROM workflow_run w
            USING d
            WHERE w.id = d.run_id AND d.status = 'done' AND w.driver = 'hub'
              AND w.status = 'succeeded'
           RETURNING w.id
         )
         SELECT (SELECT count(*) FROM d)::int AS deliveries, (SELECT count(*) FROM run)::int AS runs`,
    [doneBefore, failedBefore, PRUNE_BATCH],
    (row: { deliveries: number; runs: number }) => row,
  );

  // Events with a pending, running or paused delivery stay: `deliver` reads them.
  const events = await count(
    pool,
    `DELETE FROM workflow_event WHERE id IN (
           SELECT e.id FROM workflow_event e
            WHERE e.processed_at IS NOT NULL AND e.occurred_at < $1 AND e.processed_at < $1
              AND NOT EXISTS (
                SELECT 1 FROM hub_delivery d
                 WHERE d.event_id = e.id AND d.status IN ('pending', 'running', 'paused'))
            LIMIT $2)`,
    [eventsBefore, PRUNE_BATCH],
  );

  return { deliveries: pruned?.deliveries ?? 0, events, runs: pruned?.runs ?? 0 };
}

/** `HubStore.redrive`. */
export const redrive = (pool: Pool, filter: RedriveFilter, at: Date) =>
  count(
    pool,
    `WITH d AS (
           UPDATE hub_delivery
              SET status = 'pending', attempts = 0, next_attempt_at = $4, finished_at = NULL
            WHERE status = 'failed' AND listener = $1
              AND ($2::text IS NULL OR workspace_id = $2)
              AND ($3::timestamptz IS NULL OR finished_at >= $3)
           RETURNING run_id
         ), run AS (
           UPDATE workflow_run w SET status = 'queued', error = NULL, finished_at = NULL
             FROM d WHERE w.id = d.run_id AND w.driver = 'hub' AND w.status = 'failed'
           RETURNING w.id
         ), step AS (
           UPDATE workflow_step_run s
              SET status = 'pending', error = NULL, finished_at = NULL
             FROM run WHERE s.run_id = run.id AND s.node_key = $5
         )
         SELECT 1 FROM d`,
    [filter.listener, filter.workspaceId ?? null, filter.since ?? null, at, BUILTIN_STEP_KEY],
  );

/** `HubStore.pendingKeys`. */
export const pendingKeys = (pool: Pool, workspaceId: string, listener: string) =>
  many(
    pool,
    `SELECT listener, workspace_id, subject_key FROM hub_delivery
          WHERE workspace_id = $1 AND listener = $2 AND status = 'pending'
          GROUP BY listener, workspace_id, subject_key
          ORDER BY min(created_at)`,
    [workspaceId, listener],
    keyOf,
  );

/** `HubStore.checkPaused`. */
export const checkPaused = async (pool: Pool, workspaceId: string, listener: string) =>
  ((
    await pool.query(
      `SELECT 1 FROM workflow
            WHERE workspace_id = $1 AND preset_key = $2 AND owner_kind = 'system'
              AND status = 'paused'
            LIMIT 1`,
      [workspaceId, checkKey(listener)],
    )
  ).rowCount ?? 0) > 0;

/** `HubStore.staleListenerStates`. */
export const staleListenerStates = async (
  pool: Pool,
  listeners: readonly ListenerVersion[],
  limit: number,
): Promise<readonly StaleListenerState[]> =>
  listeners.length === 0
    ? []
    : many(
        pool,
        `SELECT l.listener, w.id AS workspace_id, l.version
               FROM unnest($1::text[], $2::int[]) AS l(listener, version)
               CROSS JOIN workspace w
               LEFT JOIN hub_listener_state s ON s.workspace_id = w.id AND s.listener = l.listener
              WHERE (s.version IS NULL OR s.version < l.version)
                -- A paused check reconciles when it resumes (ADR 0057).
                AND NOT EXISTS (
                  SELECT 1 FROM workflow f
                   WHERE f.workspace_id = w.id AND f.preset_key = 'check:' || l.listener
                     AND f.owner_kind = 'system' AND f.status = 'paused')
              ORDER BY l.listener, w.id
              LIMIT $3`,
        [
          listeners.map((entry) => entry.listener),
          listeners.map((entry) => String(entry.version)),
          limit,
        ],
        (row: { listener: string; workspace_id: string; version: number }) => ({
          listener: row.listener,
          workspaceId: row.workspace_id,
          version: row.version,
        }),
      );

/** Sets the workspace's `hub_listener_state` in the reconcile's transaction. */
export async function saveListenerState(
  tx: DbTx,
  state: StaleListenerState,
  daily: boolean,
  at: Date,
) {
  const stamp = at.toISOString();

  await tx.execute(
    tx.raw.sql`INSERT INTO hub_listener_state AS s
        (workspace_id, listener, version, reconciled_at, daily_at)
      VALUES (${state.workspaceId}, ${state.listener}, ${state.version}::int,
              ${stamp}::timestamptz, CASE WHEN ${daily} THEN ${stamp}::timestamptz END)
      ON CONFLICT (workspace_id, listener) DO UPDATE
        SET version = greatest(s.version, excluded.version),
            reconciled_at = excluded.reconciled_at,
            daily_at = coalesce(excluded.daily_at, s.daily_at)`
      .affectedCount()
      .build(),
  );
}

/** Every workspace, for the daily pass and a reconcile of all. */
export const workspaces = (pool: Pool) =>
  many(pool, "SELECT id FROM workspace ORDER BY id", [], (row: { id: string }) => row.id);
