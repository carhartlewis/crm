/** Row shapes and keys the hub's Postgres adapter shares (ADR 0054, spec 8). */
import type { StoredEvent } from "@comp/core/events";
import type { QueryResultRow } from "pg";
import type { Db, Param } from "../../workflows/workflow-store-pg.ts";
import type { DeliveryKey } from "../hub-store.ts";

export interface EventDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly type: string;
  readonly subject_id: string | null;
  readonly actor_user_id: string | null;
  readonly occurred_at: Date;
  readonly payload: unknown;
  readonly depth: number;
}

export const storedOf = (row: EventDbRow): StoredEvent => ({
  id: row.id,
  workspaceId: row.workspace_id,
  type: row.type,
  subjectId: row.subject_id,
  actorUserId: row.actor_user_id,
  occurredAt: row.occurred_at,
  payload: row.payload,
  depth: row.depth,
});

export interface OpenDeliveryDbRow extends QueryResultRow {
  readonly id: string;
  readonly status: string;
  readonly attempts: number;
  readonly next_attempt_at: Date;
  readonly leased_until: Date | null;
  readonly event_id: string;
  readonly workspace_id: string;
  readonly type: string | null;
  readonly subject_id: string | null;
  readonly actor_user_id: string | null;
  readonly occurred_at: Date | null;
  readonly payload: unknown;
  readonly depth: number | null;
  readonly run_id: string | null;
}

export interface KeyDbRow extends QueryResultRow {
  readonly listener: string;
  readonly workspace_id: string;
  readonly subject_key: string;
}

export const keyOf = (row: KeyDbRow): DeliveryKey => ({
  listener: row.listener,
  workspaceId: row.workspace_id,
  subjectKey: row.subject_key,
});

/** The preset key of a listener's check workflow (ADR 0057). */
export const checkKey = (listener: string) => `check:${listener}`;

/** The advisory lock of one key (spec 8.1). */
export const lockKey = (key: DeliveryKey) => `${key.listener}:${key.workspaceId}:${key.subjectKey}`;

/** The rows one statement changed. */
export const count = async (db: Db, query: string, params: readonly Param[]) =>
  (await db.query(query, [...params])).rowCount ?? 0;
