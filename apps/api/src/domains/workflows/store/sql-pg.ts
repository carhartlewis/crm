import type { JsonValue } from "@comp/workflows/json";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import type {
  CreatedRun,
  ListeningTrigger,
  NewRun,
  RunRow,
  TriggerRow,
  VersionRow,
  WorkflowRow,
} from "./rows.ts";
import { runOf, versionOf, workflowOf } from "./rows-pg.ts";

/**
 * The workflow store on Postgres (spec 7), with raw SQL over the shared pool: the engine needs
 * conditional updates, `FOR UPDATE SKIP LOCKED` and ON CONFLICT on partial indexes. Rows come
 * back as the tables define them (snake_case; `pg` reads `timestamptz` as `Date` and `jsonb` as
 * JSON) and leave as camelCase.
 */

export type Db = Pool | PoolClient;

/** A query parameter: text, numbers, flags, times, JSON text or text arrays. */
export type Param = string | number | boolean | Date | null | readonly (string | null)[];

export const LIVE = "('queued', 'running', 'waiting')";

/** JSON text for a `jsonb` parameter; SQL null for no value. */
export const jsonText = (value: JsonValue | null | undefined) =>
  value === null || value === undefined ? null : JSON.stringify(value);

/** Every field a run, step or item patch may set. */
interface Patch {
  readonly status?: string | undefined;
  readonly skippedReason?: string | null | undefined;
  readonly error?: string | null | undefined;
  readonly actsAs?: string | null | undefined;
  readonly startedAt?: Date | null | undefined;
  readonly finishedAt?: Date | null | undefined;
  readonly output?: JsonValue | null | undefined;
  readonly wouldDo?: JsonValue | null | undefined;
  readonly log?: string | null | undefined;
  readonly attempt?: number | undefined;
  readonly resumeAt?: Date | null | undefined;
  readonly resumeState?: JsonValue | null | undefined;
  readonly eveSessionId?: string | null | undefined;
  readonly leaseUntil?: Date | null | undefined;
}

/** `a = $n, b = $n+1` for the fields a patch sets, and their values. */
export function setClause(patch: Patch, first: number) {
  const parts: string[] = [];
  const values: Param[] = [];

  const add = (column: string, value: Param | undefined, cast = "") => {
    if (value === undefined) return;

    values.push(value);
    parts.push(`${column} = $${first + values.length - 1}${cast}`);
  };

  const addJson = (column: string, value: JsonValue | null | undefined) => {
    if (value !== undefined) add(column, jsonText(value), "::jsonb");
  };

  add("status", patch.status);
  add("skipped_reason", patch.skippedReason);
  add("error", patch.error);
  add("acts_as", patch.actsAs);
  add("started_at", patch.startedAt);
  add("finished_at", patch.finishedAt);
  addJson("output", patch.output);
  addJson("would_do", patch.wouldDo);
  add("log", patch.log);
  add("attempt", patch.attempt);
  add("resume_at", patch.resumeAt);
  addJson("resume_state", patch.resumeState);
  add("eve_session_id", patch.eveSessionId);
  add("lease_until", patch.leaseUntil);

  return { sql: parts.join(", "), values };
}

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

export async function changed(db: Db, query: string, params: readonly Param[]) {
  return ((await db.query(query, [...params])).rowCount ?? 0) > 0;
}

export async function transaction<A>(
  pool: Pool,
  fn: (client: PoolClient) => Promise<A>,
): Promise<A> {
  const client = await pool.connect();

  try {
    await client.query("BEGIN");

    const result = await fn(client);

    await client.query("COMMIT");

    return result;
  } catch (cause) {
    await client.query("ROLLBACK").catch(() => undefined);

    throw cause;
  } finally {
    client.release();
  }
}

/**
 * Inserts runs and the step rows of the ones it wrote, in one statement (so it is atomic without a
 * transaction). ON CONFLICT DO NOTHING on every unique key, the live dedupe index too; a run that
 * clashes with one before it in the list is skipped as if inserted after it. The runs written, in
 * list order.
 */
export async function insertRunRows(db: Db, runs: readonly NewRun[]): Promise<RunRow[]> {
  if (runs.length === 0) return [];

  const steps = runs.flatMap((run) => run.steps.map((step) => ({ ...step, runId: run.id })));
  const column = <A extends string | null>(pick: (run: NewRun) => A) => runs.map(pick);

  const written = await many(
    db,
    `WITH run AS (
       INSERT INTO workflow_run (id, workspace_id, workflow_id, version_id, trigger_type, event_id,
              trigger_id, scheduled_slot, request_key, dedupe_key, input, subject_kind, subject_id,
              started_by, acts_as, driver)
       SELECT r.id, r.workspace_id, r.workflow_id, r.version_id, r.trigger_type, r.event_id,
              r.trigger_id, r.scheduled_slot, r.request_key, r.dedupe_key, r.input::jsonb,
              r.subject_kind, r.subject_id, r.started_by, r.acts_as, r.driver
         FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[], $6::text[],
                     $7::text[], $8::timestamptz[], $9::text[], $10::text[], $11::text[],
                     $12::text[], $13::text[], $14::text[], $15::text[], $20::text[])
              WITH ORDINALITY AS r(id, workspace_id, workflow_id, version_id, trigger_type,
                event_id, trigger_id, scheduled_slot, request_key, dedupe_key, input, subject_kind,
                subject_id, started_by, acts_as, driver, position)
        ORDER BY r.position
       ON CONFLICT DO NOTHING
       RETURNING *
     ), step AS (
       INSERT INTO workflow_step_run (id, workspace_id, run_id, node_key, node_name)
       SELECT s.id, run.workspace_id, run.id, s.node_key, s.node_name
         FROM unnest($16::text[], $17::text[], $18::text[], $19::text[])
              AS s(id, run_id, node_key, node_name)
         JOIN run ON run.id = s.run_id
       ON CONFLICT DO NOTHING
     )
     SELECT * FROM run`,
    [
      column((run) => run.id),
      column((run) => run.workspaceId),
      column((run) => run.workflowId),
      column((run) => run.versionId),
      column((run) => run.triggerType),
      column((run) => run.eventId),
      column((run) => run.triggerId),
      column((run) => run.scheduledSlot?.toISOString() ?? null),
      column((run) => run.requestKey),
      column((run) => run.dedupeKey),
      column((run) => jsonText(run.input)),
      column((run) => run.subjectKind),
      column((run) => run.subjectId),
      column((run) => run.startedBy),
      column((run) => run.actsAs),
      steps.map((step) => step.id),
      steps.map((step) => step.runId),
      steps.map((step) => step.nodeKey),
      steps.map((step) => step.nodeName),
      column((run) => run.driver ?? "engine"),
    ],
    runOf,
  );

  const order = new Map(runs.map((run, index) => [run.id, index]));

  return written.toSorted((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

export const createdFrom = (run: RunRow): CreatedRun => ({
  id: run.id,
  workspaceId: run.workspaceId,
  workflowId: run.workflowId,
  eventId: run.eventId,
});

/** Workflows and their active versions by workflow id. */
export async function workflowsWithVersions(db: Db, workflowIds: readonly string[]) {
  const workflows = new Map<string, WorkflowRow>();
  const versions = new Map<string, VersionRow>();

  if (workflowIds.length === 0) return { workflows, versions };

  for (const workflow of await many(
    db,
    "SELECT * FROM workflow WHERE id = ANY($1::text[])",
    [[...new Set(workflowIds)]],
    workflowOf,
  ))
    workflows.set(workflow.id, workflow);

  const versionIds = [...workflows.values()].flatMap((workflow) =>
    workflow.activeVersionId ? [workflow.activeVersionId] : [],
  );

  if (versionIds.length > 0) {
    for (const version of await many(
      db,
      "SELECT * FROM workflow_version WHERE id = ANY($1::text[])",
      [versionIds],
      versionOf,
    ))
      versions.set(version.id, version);
  }

  return { workflows, versions };
}

/** Each trigger with its workflow and the version that workflow would run. */
export function listeningFrom(
  triggers: readonly TriggerRow[],
  workflows: ReadonlyMap<string, WorkflowRow>,
  versions: ReadonlyMap<string, VersionRow>,
): ListeningTrigger[] {
  return triggers.flatMap((trigger) => {
    const workflow = workflows.get(trigger.workflowId);

    if (!workflow) return [];

    const version = workflow.activeVersionId
      ? (versions.get(workflow.activeVersionId) ?? null)
      : null;

    return [{ trigger, workflow, version }];
  });
}
