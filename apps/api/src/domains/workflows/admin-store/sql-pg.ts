import type { JsonValue } from "@comp/workflows/json";
import type { SuspendedReason, WorkflowStatusValue } from "@comp/workflows/model";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import type {
  AdminItem,
  AdminRun,
  AdminStep,
  AdminVersion,
  AdminWorkflow,
} from "../workflow-admin-store.ts";

/**
 * The admin store's SQL helpers: rows as `pg` reads them, their camelCase rows, and the
 * transaction that reads its txid (ADR 0012).
 */

export type Db = Pool | PoolClient;

export type Param = string | number | boolean | Date | null | readonly string[];

export interface WorkflowDbRow extends QueryResultRow {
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

export interface VersionDbRow extends QueryResultRow {
  readonly id: string;
  readonly workflow_id: string;
  readonly revision: number;
  readonly definition: JsonValue;
  readonly source: string;
  readonly published_by: string | null;
  readonly note: string | null;
  readonly created_at: Date;
}

export interface RunDbRow extends QueryResultRow {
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

export interface StepDbRow extends QueryResultRow {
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

export interface ItemDbRow extends QueryResultRow {
  readonly node_key: string;
  readonly index: number;
  readonly items: JsonValue;
  readonly status: string;
  readonly output: JsonValue | null;
  readonly error: string | null;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
}

export const workflowOf = (row: WorkflowDbRow): AdminWorkflow => ({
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

export const versionOf = (row: VersionDbRow): AdminVersion => ({
  id: row.id,
  workflowId: row.workflow_id,
  revision: row.revision,
  definition: row.definition,
  source: row.source,
  publishedBy: row.published_by,
  note: row.note,
  createdAt: row.created_at,
});

export const runOf = (row: RunDbRow): AdminRun => ({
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

export const stepOf = (row: StepDbRow): AdminStep => ({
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

export const itemOf = (row: ItemDbRow): AdminItem => ({
  nodeKey: row.node_key,
  index: row.index,
  items: row.items,
  status: row.status,
  output: row.output,
  error: row.error,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

export const jsonText = (value: JsonValue | null) =>
  value === null ? null : JSON.stringify(value);

export async function one<R extends QueryResultRow, A>(
  db: Db,
  query: string,
  params: readonly Param[],
  map: (row: R) => A,
): Promise<A | null> {
  const [row] = (await db.query<R>(query, [...params])).rows;

  return row ? map(row) : null;
}

export async function many<R extends QueryResultRow, A>(
  db: Db,
  query: string,
  params: readonly Param[],
  map: (row: R) => A,
): Promise<A[]> {
  return (await db.query<R>(query, [...params])).rows.map(map);
}

/** Runs `fn` in one transaction and reads its txid inside it. */
export async function transact<A>(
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
export class Refused<E> {
  constructor(readonly error: E) {}
}

export const LOCK = "SELECT * FROM workflow WHERE id = $1 AND workspace_id = $2 FOR UPDATE";

export const INSERT_TRIGGER = `INSERT INTO workflow_trigger (id, workspace_id, workflow_id, type, config, enabled, next_run_at)
  VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`;
