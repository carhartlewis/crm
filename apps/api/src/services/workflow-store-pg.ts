import type { JsonValue } from "@comp/workflows/json";
import type {
  ItemStatusValue,
  RunStatusValue,
  RunTriggerType,
  SuspendedReason,
} from "@comp/workflows/model";
import type { StepStatus } from "@comp/workflows/graph";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  definitionJson,
  type CreatedRun,
  type InsertRunResult,
  type ItemRow,
  type ListeningTrigger,
  type NewRun,
  type RunRow,
  type StepRow,
  type TriggerRow,
  type VersionRow,
  type WorkflowRow,
  type WorkflowStore,
} from "./workflow-store.ts";
import { insertDraft, setActive } from "./workflow-draft-columns.ts";

/**
 * The workflow store on Postgres (spec 7), with raw SQL over the shared pool: the engine needs
 * conditional updates, `FOR UPDATE SKIP LOCKED` and ON CONFLICT on partial indexes. Rows come
 * back as the tables define them (snake_case; `pg` reads `timestamptz` as `Date` and `jsonb` as
 * JSON) and leave as camelCase.
 */

export type Db = Pool | PoolClient;

/** A query parameter: text, numbers, flags, times, JSON text or text arrays. */
export type Param = string | number | boolean | Date | null | readonly (string | null)[];

const LIVE = "('queued', 'running', 'waiting')";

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

interface WorkflowDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly owner_kind: string;
  readonly preset_key: string | null;
  readonly preset_version: number | null;
  readonly customized_at: Date | null;
  readonly status: WorkflowRow["status"];
  readonly draft_definition: JsonValue | null;
  readonly active_version_id: string | null;
  readonly concurrency: number;
  readonly consecutive_failures: number;
  readonly suspended_reason: SuspendedReason | null;
}

interface VersionDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly workflow_id: string;
  readonly revision: number;
  readonly definition: JsonValue;
  readonly source: string;
  readonly published_by: string | null;
}

interface TriggerDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly workflow_id: string;
  readonly type: string;
  readonly config: JsonValue;
  readonly enabled: boolean;
  readonly next_run_at: Date | null;
}

interface RunDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly workflow_id: string;
  readonly version_id: string;
  readonly trigger_type: RunTriggerType;
  readonly event_id: string | null;
  readonly trigger_id: string | null;
  readonly scheduled_slot: Date | null;
  readonly request_key: string | null;
  readonly dedupe_key: string | null;
  readonly input: JsonValue | null;
  readonly subject_kind: string | null;
  readonly subject_id: string | null;
  readonly status: RunStatusValue;
  readonly skipped_reason: string | null;
  readonly error: string | null;
  readonly started_by: string | null;
  readonly acts_as: string | null;
  readonly driver: string;
  readonly created_at: Date;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
}

interface StepDbRow extends QueryResultRow {
  readonly id: string;
  readonly run_id: string;
  readonly node_key: string;
  readonly node_name: string;
  readonly status: StepStatus;
  readonly output: JsonValue | null;
  readonly error: string | null;
  readonly would_do: JsonValue | null;
  readonly log: string | null;
  readonly attempt: number;
  readonly resume_at: Date | null;
  readonly resume_state: JsonValue | null;
  readonly eve_session_id: string | null;
  readonly lease_until: Date | null;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
}

interface ItemDbRow extends QueryResultRow {
  readonly id: string;
  readonly run_id: string;
  readonly node_key: string;
  readonly index: number;
  readonly items: JsonValue;
  readonly status: ItemStatusValue;
  readonly output: JsonValue | null;
  readonly error: string | null;
  readonly attempt: number;
  readonly eve_session_id: string | null;
  readonly lease_until: Date | null;
  readonly started_at: Date | null;
  readonly finished_at: Date | null;
}

interface CreatedDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly workflow_id: string;
  readonly event_id: string | null;
}

const workflowOf = (row: WorkflowDbRow): WorkflowRow => ({
  id: row.id,
  workspaceId: row.workspace_id,
  ownerKind: row.owner_kind === "system" ? "system" : "workspace",
  presetKey: row.preset_key,
  presetVersion: row.preset_version,
  customizedAt: row.customized_at,
  status: row.status,
  draftDefinition: row.draft_definition,
  activeVersionId: row.active_version_id,
  concurrency: row.concurrency,
  consecutiveFailures: row.consecutive_failures,
  suspendedReason: row.suspended_reason,
});

const versionOf = (row: VersionDbRow): VersionRow => ({
  id: row.id,
  workspaceId: row.workspace_id,
  workflowId: row.workflow_id,
  revision: row.revision,
  definition: row.definition,
  source: row.source,
  publishedBy: row.published_by,
});

export const triggerOf = (row: TriggerDbRow): TriggerRow => ({
  id: row.id,
  workspaceId: row.workspace_id,
  workflowId: row.workflow_id,
  type: row.type === "schedule" ? "schedule" : "event",
  config: row.config,
  enabled: row.enabled,
  nextRunAt: row.next_run_at,
});

const runOf = (row: RunDbRow): RunRow => ({
  id: row.id,
  workspaceId: row.workspace_id,
  workflowId: row.workflow_id,
  versionId: row.version_id,
  triggerType: row.trigger_type,
  eventId: row.event_id,
  triggerId: row.trigger_id,
  scheduledSlot: row.scheduled_slot,
  requestKey: row.request_key,
  dedupeKey: row.dedupe_key,
  input: row.input,
  subjectKind: row.subject_kind,
  subjectId: row.subject_id,
  status: row.status,
  skippedReason: row.skipped_reason,
  error: row.error,
  startedBy: row.started_by,
  actsAs: row.acts_as,
  driver: row.driver === "hub" || row.driver === "scans" ? row.driver : "engine",
  createdAt: row.created_at,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

const stepOf = (row: StepDbRow): StepRow => ({
  id: row.id,
  runId: row.run_id,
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
  leaseUntil: row.lease_until,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

const itemOf = (row: ItemDbRow): ItemRow => ({
  id: row.id,
  runId: row.run_id,
  nodeKey: row.node_key,
  index: row.index,
  items: row.items,
  status: row.status,
  output: row.output,
  error: row.error,
  attempt: row.attempt,
  eveSessionId: row.eve_session_id,
  leaseUntil: row.lease_until,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
});

const createdOf = (row: CreatedDbRow): CreatedRun => ({
  id: row.id,
  workspaceId: row.workspace_id,
  workflowId: row.workflow_id,
  eventId: row.event_id,
});

/** JSON text for a `jsonb` parameter; SQL null for no value. */
const jsonText = (value: JsonValue | null | undefined) =>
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
function setClause(patch: Patch, first: number) {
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

async function one<R extends QueryResultRow, A>(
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

async function changed(db: Db, query: string, params: readonly Param[]) {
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

const INSERT_VERSION = `INSERT INTO workflow_version (id, workspace_id, workflow_id, revision, definition, source, published_by, note)
  VALUES ($1, $2, $3, $4, $5::jsonb, $6, NULL, $7)`;

/** A preset version that keeps a publisher: a check's locked merge (ADR 0057). */
const INSERT_VERSION_BY = `INSERT INTO workflow_version (id, workspace_id, workflow_id, revision, definition, source, published_by, note)
  VALUES ($1, $2, $3, $4, $5::jsonb, $6, $8, $7)`;

const INSERT_TRIGGER = `INSERT INTO workflow_trigger (id, workspace_id, workflow_id, type, config, enabled, next_run_at)
  VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`;

/**
 * Companies and contacts whose research is open and that no live run of their research workflow
 * is about. The table names come from this file.
 */
const OPEN_RECORDS = ["company", "contact"]
  .map(
    (kind) => `SELECT '${kind}' AS kind, t.id, t.workspace_id, t.created_at FROM ${kind} t
        WHERE t.archived_at IS NULL AND t.enrichment_status IN ('pending', 'running')
          AND NOT EXISTS (
            SELECT 1 FROM workflow_run r JOIN workflow w ON w.id = r.workflow_id
             WHERE r.workspace_id = t.workspace_id AND r.subject_kind = '${kind}'
               AND r.subject_id = t.id AND r.status IN ${LIVE}
               AND w.preset_key = 'research-${kind}')`,
  )
  .join(" UNION ALL ");

interface PendingDbRow {
  kind: string;
  id: string;
  workspace_id: string;
  created_at: Date;
}

const pendingOf = (row: PendingDbRow) => ({
  kind: row.kind === "contact" ? ("contact" as const) : ("company" as const),
  id: row.id,
  workspaceId: row.workspace_id,
  createdAt: row.created_at,
});

export function pgWorkflowStore(pool: Pool, newEventId: () => string): WorkflowStore {
  return {
    recordEvents: async (events) => {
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
    },

    claimSchedules: (at, limit, plan) =>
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

    pruneRuns: async (before, after, limit, window) =>
      (await one(
        pool,
        PRUNE_RUNS,
        [before, after ?? "-infinity", window, limit],
        (row: { deleted: number; scanned: number; cursor: string | null }) => row,
      )) ?? { deleted: 0, scanned: 0, cursor: null },

    prunePreviewVersions: async (before, limit) =>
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

    insertRun: async (run): Promise<InsertRunResult> => {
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
    },

    run: (runId) => one(pool, "SELECT * FROM workflow_run WHERE id = $1", [runId], runOf),

    claimRun: (runId) =>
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

    updateRun: async (runId, patch, from) => {
      const set = setClause(patch, 3);

      return set.sql
        ? changed(
            pool,
            `UPDATE workflow_run SET ${set.sql} WHERE id = $1 AND status = ANY($2::text[])`,
            [runId, [...from], ...set.values],
          )
        : false;
    },

    workflow: (workflowId) =>
      one(pool, "SELECT * FROM workflow WHERE id = $1", [workflowId], workflowOf),

    version: (versionId) =>
      one(pool, "SELECT * FROM workflow_version WHERE id = $1", [versionId], versionOf),

    insertPreviewVersion: (workflow, definition, startedBy, versionId) =>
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

    steps: (runId) =>
      many(pool, "SELECT * FROM workflow_step_run WHERE run_id = $1", [runId], stepOf),

    updateStep: async (runId, nodeKey, patch, from) => {
      const set = setClause(patch, 4);

      return set.sql
        ? changed(
            pool,
            `UPDATE workflow_step_run SET ${set.sql}
              WHERE run_id = $1 AND node_key = $2 AND ($3::text[] IS NULL OR status = ANY($3::text[]))`,
            [runId, nodeKey, from ? [...from] : null, ...set.values],
          )
        : false;
    },

    items: (runId, nodeKey) =>
      many(
        pool,
        'SELECT * FROM workflow_step_item WHERE run_id = $1 AND node_key = $2 ORDER BY "index"',
        [runId, nodeKey],
        itemOf,
      ),

    insertItems: async (run, nodeKey, batches) => {
      if (batches.length === 0) return;

      await pool.query(
        `INSERT INTO workflow_step_item (id, workspace_id, run_id, node_key, "index", items)
         SELECT item.id, $1, $2, $3, item.position - 1, item.items::jsonb
           FROM unnest($4::text[], $5::text[]) WITH ORDINALITY AS item(id, items, position)
         ON CONFLICT DO NOTHING`,
        [
          run.workspaceId,
          run.id,
          nodeKey,
          batches.map((batch) => batch.id),
          batches.map((batch) => JSON.stringify(batch.items)),
        ],
      );
    },

    updateItem: async (runId, nodeKey, index, patch, from) => {
      const set = setClause(patch, 5);

      return set.sql
        ? changed(
            pool,
            `UPDATE workflow_step_item SET ${set.sql}
              WHERE run_id = $1 AND node_key = $2 AND "index" = $3
                AND ($4::text[] IS NULL OR status = ANY($4::text[]))`,
            [runId, nodeKey, index, from ? [...from] : null, ...set.values],
          )
        : false;
    },

    cancelPendingItems: async (runId) => {
      await pool.query(
        "UPDATE workflow_step_item SET status = 'canceled', finished_at = now() WHERE run_id = $1 AND status = 'pending'",
        [runId],
      );
    },

    cancelRun: (runId, finishedAt) =>
      transaction(pool, async (client) => {
        const ended = await changed(
          client,
          // A run the hub or the scans drive ends with its delivery or scan (ADR 0057).
          `UPDATE workflow_run SET status = 'canceled', finished_at = $2
            WHERE id = $1 AND status IN ${LIVE} AND driver = 'engine'`,
          [runId, finishedAt],
        );

        if (!ended) return null;

        await client.query(
          "UPDATE workflow_step_item SET status = 'canceled', finished_at = now() WHERE run_id = $1 AND status = 'pending'",
          [runId],
        );

        // A stopped run's scheduled captures leave the desktop app's queue (ADR 0061).
        await client.query(
          `UPDATE desktop_capture_job
              SET status = 'failed', error = 'The run was stopped.', finished_at = now()
            WHERE run_id = $1 AND status = 'pending'`,
          [runId],
        );

        const row = (
          await client.query<{ txid: string }>("SELECT pg_current_xact_id()::xid::text AS txid")
        ).rows[0];

        const txid = Number(row?.txid);

        if (!Number.isSafeInteger(txid)) throw new Error(`Unexpected transaction id: ${row?.txid}`);

        return { txid };
      }),

    countRun: async (workflowId, failed) =>
      (await one(
        pool,
        `UPDATE workflow SET consecutive_failures = CASE WHEN $2 THEN consecutive_failures + 1 ELSE 0 END
          WHERE id = $1 RETURNING consecutive_failures`,
        [workflowId, failed],
        (row: { consecutive_failures: number }) => row.consecutive_failures,
      )) ?? 0,

    suspendWorkflow: async (workflowId, reason) => {
      await pool.query(
        "UPDATE workflow SET suspended_reason = $2, updated_at = now() WHERE id = $1",
        [workflowId, reason],
      );
    },

    hasLiveRun: async (workspaceId, workflowId, subjectKind, subjectId) =>
      changed(
        pool,
        `SELECT 1 FROM workflow_run
          WHERE workspace_id = $1 AND workflow_id = $2 AND subject_kind = $3 AND subject_id = $4
            AND status IN ${LIVE}
          LIMIT 1`,
        [workspaceId, workflowId, subjectKind, subjectId],
      ),

    presetWorkflow: (workspaceId, presetKey) =>
      one(
        pool,
        "SELECT * FROM workflow WHERE workspace_id = $1 AND preset_key = $2",
        [workspaceId, presetKey],
        workflowOf,
      ),

    isMember: (workspaceId, userId) =>
      changed(
        pool,
        'SELECT 1 FROM "member" WHERE "organizationId" = $1 AND "userId" = $2 LIMIT 1',
        [workspaceId, userId],
      ),

    workspaceOwner: (workspaceId) =>
      one(
        pool,
        `SELECT "userId" AS user_id FROM "member" WHERE "organizationId" = $1
          ORDER BY (role = 'owner') DESC, "createdAt" LIMIT 1`,
        [workspaceId],
        (row: { user_id: string }) => row.user_id,
      ),

    user: (userId) =>
      one(
        pool,
        'SELECT name, email FROM "user" WHERE id = $1',
        [userId],
        (row: { name: string; email: string }) => ({
          name: row.name,
          email: row.email,
        }),
      ),

    setEnrichment: async (kind, workspaceId, recordId, status, error) => {
      // The kind is checked by the type, so the table name is never user text.
      const table = kind === "company" ? "company" : "contact";

      // `enriched_at` marks when research last finished; the research presets' `load` step skips
      // a record researched in the last 30 days.
      await pool.query(
        `UPDATE ${table} SET enrichment_status = $3, enrichment_error = $4, updated_at = now(),
                enriched_at = CASE WHEN $3 = 'complete' THEN now() ELSE enriched_at END
          WHERE id = $1 AND workspace_id = $2
            AND (enrichment_status IS DISTINCT FROM $3 OR enrichment_error IS DISTINCT FROM $4)`,
        [recordId, workspaceId, status, error],
      );
    },

    expiredLeases: (at) =>
      many(
        pool,
        `SELECT run_id, workspace_id, node_key, NULL::int AS item_index, eve_session_id
           FROM workflow_step_run step
          WHERE lease_until IS NOT NULL AND status IN ('running', 'waiting') AND lease_until < $1
            AND eve_session_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM workflow_run run
                         WHERE run.id = step.run_id AND run.driver = 'engine')
         UNION ALL
         SELECT run_id, workspace_id, node_key, "index" AS item_index, eve_session_id
           FROM workflow_step_item item
          WHERE lease_until IS NOT NULL AND status IN ('running', 'waiting') AND lease_until < $1
            AND eve_session_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM workflow_run run
                         WHERE run.id = item.run_id AND run.driver = 'engine')
         LIMIT 500`,
        [at],
        (row: {
          run_id: string;
          workspace_id: string;
          node_key: string;
          item_index: number | null;
          eve_session_id: string;
        }) => ({
          runId: row.run_id,
          workspaceId: row.workspace_id,
          nodeKey: row.node_key,
          itemIndex: row.item_index,
          sessionId: row.eve_session_id,
        }),
      ),

    liveRuns: (statuses, before, limit) =>
      many(
        pool,
        `SELECT * FROM workflow_run
          WHERE status IN ${LIVE} AND driver = 'engine' AND status = ANY($1::text[])
            AND created_at < $2
          ORDER BY created_at LIMIT $3`,
        [[...statuses], before, limit],
        runOf,
      ),

    stalledSteps: (before) =>
      many(
        pool,
        `SELECT run_id, node_key, NULL::int AS item_index FROM workflow_step_run step
          WHERE status = 'running' AND eve_session_id IS NULL AND started_at < $1
            AND EXISTS (SELECT 1 FROM workflow_run run
                         WHERE run.id = step.run_id AND run.driver = 'engine')
         UNION ALL
         SELECT run_id, node_key, "index" AS item_index FROM workflow_step_item item
          WHERE status = 'running' AND eve_session_id IS NULL AND started_at < $1
            AND EXISTS (SELECT 1 FROM workflow_run run
                         WHERE run.id = item.run_id AND run.driver = 'engine')
         LIMIT 500`,
        [before],
        (row: { run_id: string; node_key: string; item_index: number | null }) => ({
          runId: row.run_id,
          nodeKey: row.node_key,
          itemIndex: row.item_index,
        }),
      ),

    idleWaits: (at, before) =>
      many(
        pool,
        `SELECT run.id FROM workflow_run run
          WHERE run.status = 'waiting' AND run.driver = 'engine' AND run.created_at < $2
            AND NOT EXISTS (
              SELECT 1 FROM workflow_step_run step
               WHERE step.run_id = run.id AND step.status = 'waiting'
                 AND (step.resume_at > $1 OR step.lease_until > $1))
            AND NOT EXISTS (
              SELECT 1 FROM workflow_step_item item
               WHERE item.run_id = run.id AND item.status IN ('running', 'waiting')
                 AND item.lease_until > $1)
          ORDER BY run.created_at
          LIMIT 500`,
        [at, before],
        (row: { id: string }) => row.id,
      ),

    workspaces: () =>
      many(pool, "SELECT id FROM workspace ORDER BY id", [], (row: { id: string }) => row.id),

    workspacesWithout: (presetKey) =>
      many(
        pool,
        `SELECT s.id FROM workspace s
          WHERE NOT EXISTS (
            SELECT 1 FROM workflow w WHERE w.workspace_id = s.id AND w.preset_key = $1)
          ORDER BY s.id`,
        [presetKey],
        (row: { id: string }) => row.id,
      ),

    archivePresetWorkflows: async (presetKeys, workspaceId) =>
      (
        await pool.query(
          `UPDATE workflow SET status = 'archived', updated_at = now()
            WHERE owner_kind = 'system' AND preset_key = ANY($1::text[]) AND status <> 'archived'
              AND ($2::text IS NULL OR workspace_id = $2)`,
          [[...presetKeys], workspaceId],
        )
      ).rowCount ?? 0,

    materialize: (plan) =>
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

    outdatedPresetWorkflows: (presetKey, version) =>
      many(
        pool,
        "SELECT * FROM workflow WHERE preset_key = $1 AND coalesce(preset_version, 0) < $2",
        [presetKey, version],
        workflowOf,
      ),

    latestRevision: async (workflowId) =>
      (await one(
        pool,
        "SELECT coalesce(max(revision), 0) AS revision FROM workflow_version WHERE workflow_id = $1",
        [workflowId],
        (row: { revision: number }) => row.revision,
      )) ?? 0,

    triggers: (workflowId) =>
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

    applyPresetUpdate: (workflowId, fromVersion, plan, options) =>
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

    pendingRecords: (limit, after) =>
      many(
        pool,
        `SELECT kind, id, workspace_id, created_at FROM (${OPEN_RECORDS}) open
          WHERE $2::timestamptz IS NULL OR (created_at, id) > ($2::timestamptz, $3::text)
          ORDER BY created_at, id LIMIT $1`,
        [limit, after?.createdAt ?? null, after?.id ?? null],
        pendingOf,
      ),

    unresearchedRecords: (workspaceId, kind, limit) =>
      many(
        pool,
        // The kind is checked by the type, so the table name is never user text.
        `SELECT '${kind === "contact" ? "contact" : "company"}' AS kind, t.id, t.workspace_id, t.created_at
           FROM ${kind === "contact" ? "contact" : "company"} t
          WHERE t.workspace_id = $1 AND t.archived_at IS NULL
            AND t.enrichment_status = 'pending'
            AND NOT EXISTS (
              SELECT 1 FROM workflow_run r JOIN workflow w ON w.id = r.workflow_id
               WHERE r.workspace_id = t.workspace_id AND r.subject_kind = $2 AND r.subject_id = t.id
                 AND w.preset_key = 'research-' || $2)
          ORDER BY t.created_at, t.id LIMIT $3`,
        [workspaceId, kind, limit],
        pendingOf,
      ),

    staleRecords: (before, limit) =>
      many(
        pool,
        `SELECT open.kind, open.id, open.workspace_id, open.created_at,
                last.id AS run_id, last.status AS run_status, last.skipped_reason AS run_skipped_reason,
                last.error AS run_error
           FROM (${OPEN_RECORDS}) open
           LEFT JOIN LATERAL (
             SELECT r.id, r.status, r.skipped_reason, r.error FROM workflow_run r
               JOIN workflow w ON w.id = r.workflow_id AND w.preset_key = 'research-' || open.kind
              WHERE r.workspace_id = open.workspace_id AND r.subject_kind = open.kind
                AND r.subject_id = open.id
              ORDER BY r.created_at DESC LIMIT 1) last ON true
          WHERE open.created_at < $1
          ORDER BY open.created_at, open.id LIMIT $2`,
        [before, limit],
        (
          row: PendingDbRow & {
            run_id: string | null;
            run_status: RunStatusValue | null;
            run_skipped_reason: string | null;
            run_error: string | null;
          },
        ) => ({
          ...pendingOf(row),
          lastRun:
            row.run_id && row.run_status
              ? {
                  id: row.run_id,
                  status: row.run_status,
                  skippedReason: row.run_skipped_reason,
                  error: row.run_error,
                }
              : null,
        }),
      ),
  };
}
