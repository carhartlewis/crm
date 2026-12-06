/** The `workflow_event` outbox on Postgres (ADR 0054, spec 8.1, 8.2). */
import type { Pool } from "pg";
import type { DbTx } from "../../../platform/txid.ts";
import { many } from "../../workflows/workflow-store-pg.ts";
import type { OutboxRow } from "../hub-store.ts";
import { count } from "./rows-pg.ts";

/** An outbox row as `json_to_record` reads it. */
const outboxJson = (row: OutboxRow) => ({
  id: row.id,
  workspace_id: row.workspaceId,
  type: row.type,
  subject_id: row.subjectId,
  actor_user_id: row.actorUserId,
  payload: row.payload,
  dedupe_key: row.dedupeKey,
  depth: row.depth,
  cause_event_id: row.causeEventId,
});

/**
 * Inserts outbox rows; a known dedupe key is skipped. `clock_timestamp()`, not the transaction's
 * `now()`: events of one write keep their order.
 */
const INSERT_EVENTS = `INSERT INTO workflow_event (id, workspace_id, type, subject_id, actor_user_id,
    payload, dedupe_key, depth, cause_event_id, occurred_at)
  SELECT r.id, r.workspace_id, r.type, r.subject_id, r.actor_user_id, coalesce(r.payload, '{}'),
         r.dedupe_key, r.depth, r.cause_event_id, clock_timestamp()
    FROM ROWS FROM (json_to_recordset($1::json) AS (id text, workspace_id text, type text,
         subject_id text, actor_user_id text, payload jsonb, dedupe_key text, depth int2,
         cause_event_id text))
         WITH ORDINALITY AS r(id, workspace_id, type, subject_id, actor_user_id, payload,
         dedupe_key, depth, cause_event_id, position)
   ORDER BY r.position
  ON CONFLICT (workspace_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`;

/** Inserts one event in a Prisma transaction (an API write's, or `ctx.emit`'s). */
export async function insertEventIn(tx: DbTx, row: OutboxRow) {
  await tx.execute(
    tx.raw.sql`INSERT INTO workflow_event (id, workspace_id, type, subject_id, actor_user_id,
        payload, dedupe_key, depth, cause_event_id, occurred_at)
      SELECT r.id, r.workspace_id, r.type, r.subject_id, r.actor_user_id,
             coalesce(r.payload, '{}'), r.dedupe_key, r.depth, r.cause_event_id, clock_timestamp()
        FROM json_to_record(${JSON.stringify(outboxJson(row))}::json) AS r(id text,
             workspace_id text, type text, subject_id text, actor_user_id text, payload jsonb,
             dedupe_key text, depth int2, cause_event_id text)
      ON CONFLICT (workspace_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING`
      .affectedCount()
      .build(),
  );
}

/** Inserts events outside any write; the number inserted. */
export const insertEvents = async (pool: Pool, rows: readonly OutboxRow[]) =>
  rows.length === 0 ? 0 : count(pool, INSERT_EVENTS, [JSON.stringify(rows.map(outboxJson))]);

/** The event and the events that caused it, newest first. */
export const causeChain = (pool: Pool, eventId: string, limit: number) =>
  many(
    pool,
    `WITH RECURSIVE chain (id, type, cause_event_id, step) AS (
         SELECT id, type, cause_event_id, 1 FROM workflow_event WHERE id = $1
         UNION ALL
         SELECT e.id, e.type, e.cause_event_id, chain.step + 1
           FROM workflow_event e JOIN chain ON e.id = chain.cause_event_id
          WHERE chain.step < $2)
       SELECT id, type FROM chain ORDER BY step`,
    [eventId, limit],
    (row: { id: string; type: string }) => ({ id: row.id, type: row.type }),
  );
