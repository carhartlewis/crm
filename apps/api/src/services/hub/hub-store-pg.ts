import type { Db as Prisma } from "@comp/core/db";
import type { StoredEvent } from "@comp/core/events";
import { BUILTIN_STEP_KEY } from "@comp/workflows/definition";
import type { JsonValue } from "@comp/workflows/json";
import type { Pool, QueryResultRow } from "pg";
import { DEVICE_CLOCK_ROWS } from "../devices/clock.ts";
import type { DbTx } from "../txid.ts";
import {
  createdFrom,
  type Db,
  insertRunRows,
  listeningFrom,
  many,
  type Param,
  transaction,
  triggerOf,
  workflowsWithVersions,
} from "../workflow-store-pg.ts";
import type { NewRun } from "../workflow-store.ts";
import type {
  CheckTarget,
  ClaimedDelivery,
  ClockRow,
  DeliveryKey,
  HubStore,
  OutboxRow,
} from "./hub-store.ts";

/**
 * The hub store on Postgres (ADR 0054, spec 8): raw SQL over the shared pool for the claims
 * (`FOR UPDATE SKIP LOCKED`, advisory locks, ON CONFLICT on partial indexes), and Prisma
 * transactions for `apply` and `reconcile`, which listeners write through.
 */

/** Rows one prune statement deletes, so its locks stay short. */
const PRUNE_BATCH = 5000;

interface EventDbRow extends QueryResultRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly type: string;
  readonly subject_id: string | null;
  readonly actor_user_id: string | null;
  readonly occurred_at: Date;
  readonly payload: unknown;
  readonly depth: number;
}

const storedOf = (row: EventDbRow): StoredEvent => ({
  id: row.id,
  workspaceId: row.workspace_id,
  type: row.type,
  subjectId: row.subject_id,
  actorUserId: row.actor_user_id,
  occurredAt: row.occurred_at,
  payload: row.payload,
  depth: row.depth,
});

interface OpenDeliveryDbRow extends QueryResultRow {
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

interface KeyDbRow extends QueryResultRow {
  readonly listener: string;
  readonly workspace_id: string;
  readonly subject_key: string;
}

const keyOf = (row: KeyDbRow): DeliveryKey => ({
  listener: row.listener,
  workspaceId: row.workspace_id,
  subjectKey: row.subject_key,
});

/** The preset key of a listener's check workflow (ADR 0057). */
const checkKey = (listener: string) => `check:${listener}`;

/** The workspaces' check workflows for these listeners, by `<workspace>:<listener>`. */
async function checkTargets(
  db: Db,
  workspaceIds: readonly string[],
  listeners: readonly string[],
): Promise<Map<string, CheckTarget>> {
  const targets = new Map<string, CheckTarget>();

  if (workspaceIds.length === 0 || listeners.length === 0) return targets;

  // `FOR SHARE` waits for an open pause or resume (its UPDATE holds the row), so the status read
  // below is the committed one and the resume's `paused -> pending` sees the rows written here.
  const ids = await many(
    db,
    `SELECT id FROM workflow
      WHERE workspace_id = ANY($1::text[]) AND preset_key = ANY($2::text[])
        AND owner_kind = 'system' AND status <> 'archived'
      ORDER BY id
      FOR SHARE`,
    [[...new Set(workspaceIds)], [...new Set(listeners)].map(checkKey)],
    (row: { id: string }) => row.id,
  );

  if (ids.length === 0) return targets;

  const { workflows, versions } = await workflowsWithVersions(db, ids);

  const triggers = await many(
    db,
    `SELECT * FROM workflow_trigger
      WHERE workflow_id = ANY($1::text[]) AND type = 'event' AND enabled`,
    [ids],
    triggerOf,
  );

  for (const workflow of workflows.values()) {
    const listener = workflow.presetKey?.slice("check:".length) ?? "";

    targets.set(`${workflow.workspaceId}:${listener}`, {
      workflow,
      version: workflow.activeVersionId ? (versions.get(workflow.activeVersionId) ?? null) : null,
      triggers: triggers.filter((trigger) => trigger.workflowId === workflow.id),
    });
  }

  return targets;
}

/** The advisory lock of one key (spec 8.1). */
const lockKey = (key: DeliveryKey) => `${key.listener}:${key.workspaceId}:${key.subjectKey}`;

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

/**
 * In a delivery batch's transaction (spec 10.2): each row's run gets its built-in step
 * `succeeded` with the batch's output, then `succeeded`, or `queued` for the engine when its
 * version has added steps. While the workflow is suspended the added steps are skipped and the
 * run ends. The runs handed to the engine.
 */
async function finishCheckRuns(tx: DbTx, ids: readonly string[], output: JsonValue) {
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

/** A row lost its lease while `apply` ran: the transaction rolls back. */
class LeaseLost extends Error {}

/** The time columns of spec 8.9 with a moment in `($1, $2]` (offsets of `clock.ts`). */
const CLOCK_ROWS = `
  SELECT 'signal_fix_by' AS kind, id, workspace_id, fix_by AS at, severity AS extra
    FROM control_signal
   WHERE outcome = 'fail' AND fix_by IS NOT NULL AND fix_by > $1 AND fix_by <= $2
  UNION ALL
  SELECT 'evidence_valid_until', id, workspace_id, valid_until, frequency
    FROM evidence
   WHERE valid_until IS NOT NULL AND not_applicable_reason IS NULL
     AND valid_until > $1 AND valid_until <= $2::timestamptz + interval '30 days'
     AND (valid_until <= $2 OR valid_until - make_interval(days => CASE frequency
            WHEN 'monthly' THEN 7 WHEN 'quarterly' THEN 14 WHEN 'semi_annual' THEN 21
            WHEN 'yearly' THEN 30 ELSE 0 END) BETWEEN $1::timestamptz + interval '1 microsecond' AND $2)
  UNION ALL
  SELECT 'person_check_valid_until', id, workspace_id, valid_until, kind
    FROM person_check
   WHERE valid_until IS NOT NULL AND status IN ('passed', 'exempt')
     AND valid_until > $1 AND valid_until <= $2
  UNION ALL
  SELECT 'policy_next_review', id, workspace_id, next_review_at, NULL
    FROM policy
   WHERE next_review_at IS NOT NULL AND status = 'published'
     AND next_review_at > $1 AND next_review_at <= $2::timestamptz + interval '14 days'
     AND (next_review_at <= $2 OR next_review_at - interval '14 days' > $1)
  UNION ALL
  SELECT 'vendor_review_due', id, workspace_id, review_due_at, NULL
    FROM vendor
   WHERE review_due_at IS NOT NULL AND status <> 'archived'
     AND review_due_at > $1 AND review_due_at <= $2
  UNION ALL
  SELECT 'risk_acceptance_expires', id, workspace_id, expires_at, risk_id
    FROM risk_acceptance
   WHERE revoked_at IS NULL
     AND expires_at > $1 AND expires_at <= $2::timestamptz + interval '14 days'
     AND (expires_at <= $2 OR expires_at - interval '14 days' > $1)
  UNION ALL
  SELECT 'report_valid_until', d.id, d.workspace_id, d.valid_until, d.kind
    FROM vendor_document d JOIN vendor v ON v.id = d.vendor_id
   WHERE d.valid_until IS NOT NULL AND v.status <> 'archived'
     AND d.valid_until > $1 AND d.valid_until <= $2::timestamptz + interval '30 days'
     AND (d.valid_until <= $2 OR d.valid_until - interval '30 days' > $1)
  UNION ALL ${DEVICE_CLOCK_ROWS}`;

interface ClockDbRow extends QueryResultRow {
  readonly kind: string;
  readonly id: string;
  readonly workspace_id: string;
  readonly at: Date;
  readonly extra: string | null;
}

function clockRowOf(row: ClockDbRow): ClockRow[] {
  const base = { id: row.id, workspaceId: row.workspace_id, at: row.at };

  switch (row.kind) {
    case "signal_fix_by":
      return [{ ...base, kind: "signal_fix_by", severity: row.extra }];
    case "evidence_valid_until":
      return [{ ...base, kind: "evidence_valid_until", frequency: row.extra ?? "" }];
    case "person_check_valid_until":
      return [{ ...base, kind: "person_check_valid_until", checkKind: row.extra ?? "" }];
    case "policy_next_review":
      return [{ ...base, kind: "policy_next_review" }];
    case "vendor_review_due":
      return [{ ...base, kind: "vendor_review_due" }];
    case "risk_acceptance_expires":
      return row.extra ? [{ ...base, kind: "risk_acceptance_expires", riskId: row.extra }] : [];
    case "report_valid_until":
      return row.extra ? [{ ...base, kind: "report_valid_until", documentKind: row.extra }] : [];
    case "device_last_check_in":
      return [{ ...base, kind: "device_last_check_in" }];
    default:
      return [];
  }
}

const count = async (db: Db, query: string, params: readonly Param[]) =>
  (await db.query(query, [...params])).rowCount ?? 0;

/**
 * `newId` makes delivery ids (`createId(ID_PREFIXES.hub_delivery)`); `prisma` runs the listener
 * transactions over the same pool.
 */
export function pgHubStore(pool: Pool, prisma: Prisma, newId: () => string): HubStore<DbTx> {
  return {
    insertEvents: async (rows) =>
      rows.length === 0 ? 0 : count(pool, INSERT_EVENTS, [JSON.stringify(rows.map(outboxJson))]),

    insertEventIn,

    causeChain: (eventId, limit) =>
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
      ),

    claimEvents: (limit, plan, route, planCheck) =>
      transaction(pool, async (client) => {
        const events = await many(
          client,
          `SELECT id, workspace_id, type, subject_id, actor_user_id, occurred_at, payload, depth
             FROM workflow_event
            WHERE processed_at IS NULL
            ORDER BY occurred_at
            LIMIT $1
            FOR UPDATE SKIP LOCKED`,
          [limit],
          storedOf,
        );

        if (events.length === 0) return { events, runs: [], deliveries: [], checkRuns: 0 };

        const triggers = await many(
          client,
          `SELECT t.* FROM workflow_trigger t
            WHERE t.type = 'event' AND t.enabled
              AND t.workspace_id = ANY($1::text[]) AND t.config->>'event' = ANY($2::text[])
              AND NOT EXISTS (
                SELECT 1 FROM workflow w
                 WHERE w.id = t.workflow_id AND w.preset_key LIKE 'check:%')`,
          [
            [...new Set(events.map((event) => event.workspaceId))],
            [...new Set(events.map((event) => event.type))],
          ],
          triggerOf,
        );

        const { workflows, versions } = await workflowsWithVersions(
          client,
          triggers.map((trigger) => trigger.workflowId),
        );

        const listening = listeningFrom(triggers, workflows, versions);

        // Every run the page starts, in event order, in one insert.
        const planned = events.flatMap((event) =>
          plan(
            event,
            listening.filter((entry) => entry.trigger.workspaceId === event.workspaceId),
          ),
        );

        const runs = (await insertRunRows(client, planned)).map(createdFrom);

        const routed = events.flatMap((event) =>
          route(event).map((entry) => ({
            listener: entry.listener,
            subjectKey: entry.subjectKey,
            event,
          })),
        );

        // Each delivery's run of the workspace's check workflow (ADR 0057), and `paused` while
        // that workflow is paused.
        const targets = await checkTargets(
          client,
          routed.map((entry) => entry.event.workspaceId),
          routed.map((entry) => entry.listener),
        );

        const checked = routed.map((entry) => {
          const target = targets.get(`${entry.event.workspaceId}:${entry.listener}`);

          return {
            listener: entry.listener,
            subjectKey: entry.subjectKey,
            event: entry.event,
            id: newId(),
            run: target ? planCheck(entry.event, target) : null,
            status: target?.workflow.status === "paused" ? "paused" : "pending",
          };
        });

        const inserted =
          checked.length === 0
            ? []
            : await many(
                client,
                `INSERT INTO hub_delivery (id, workspace_id, event_id, listener, subject_key,
                        status, run_id)
                 SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::text[],
                        $6::text[], $7::text[])
                 ON CONFLICT (event_id, listener) DO NOTHING
                 RETURNING id, listener, workspace_id, subject_key, status`,
                [
                  checked.map((entry) => entry.id),
                  checked.map((entry) => entry.event.workspaceId),
                  checked.map((entry) => entry.event.id),
                  checked.map((entry) => entry.listener),
                  checked.map((entry) => entry.subjectKey),
                  checked.map((entry) => entry.status),
                  checked.map((entry) => entry.run?.id ?? null),
                ],
                (row: KeyDbRow & { id: string; status: string }) => row,
              );

        const insertedIds = new Set(inserted.map((row) => row.id));

        const checkRuns = await insertRunRows(
          client,
          checked.flatMap((entry): NewRun[] =>
            entry.run && insertedIds.has(entry.id) ? [entry.run] : [],
          ),
        );

        // A run that clashed with one already there: its delivery runs without a run.
        const written = new Set(checkRuns.map((run) => run.id));

        const orphaned = checked.filter(
          (entry) => entry.run && insertedIds.has(entry.id) && !written.has(entry.run.id),
        );

        if (orphaned.length > 0)
          await client.query("UPDATE hub_delivery SET run_id = NULL WHERE id = ANY($1::text[])", [
            orphaned.map((entry) => entry.id),
          ]);

        await client.query(
          "UPDATE workflow_event SET processed_at = now() WHERE id = ANY($1::text[])",
          [events.map((event) => event.id)],
        );

        const keys = new Map(
          inserted
            .filter((row) => row.status === "pending")
            .map((row) => [lockKey(keyOf(row)), keyOf(row)]),
        );

        return { events, runs, deliveries: [...keys.values()], checkRuns: checkRuns.length };
      }),

    claimDeliveries: (key, limit, at, lease) =>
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
      }),

    completeDeliveries: async (ids, lease, apply) => {
      try {
        const handedOff = await prisma.transaction(async (tx) => {
          const output = await apply(tx);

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

          if ([...marked].length !== ids.length) throw new LeaseLost();

          return finishCheckRuns(tx, ids, output);
        });

        return { kind: "done", handedOff };
      } catch (cause) {
        if (cause instanceof LeaseLost) return { kind: "lost" };

        throw cause;
      }
    },

    releaseDeliveries: async (lease, releases) => {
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
    },

    nextAttempt: async (key) => {
      const [row] = await many(
        pool,
        `SELECT min(next_attempt_at) AS at FROM hub_delivery
          WHERE listener = $1 AND workspace_id = $2 AND subject_key = $3 AND status = 'pending'`,
        [key.listener, key.workspaceId, key.subjectKey],
        (found: { at: Date | null }) => found.at,
      );

      return row ?? null;
    },

    expireLeases: (at) =>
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
      ),

    unpauseDeliveries: (at) =>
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
      ),

    failUnknownListeners: (known, at) =>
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
      ),

    dueKeys: (at, limit) =>
      many(
        pool,
        `SELECT listener, workspace_id, subject_key FROM hub_delivery
          WHERE status = 'pending' AND next_attempt_at <= $1
          GROUP BY listener, workspace_id, subject_key
          ORDER BY min(next_attempt_at)
          LIMIT $2`,
        [at, limit],
        keyOf,
      ),

    prune: async (doneBefore, failedBefore, eventsBefore) => {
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
    },

    redrive: (filter, at) =>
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
      ),

    pendingKeys: (workspaceId, listener) =>
      many(
        pool,
        `SELECT listener, workspace_id, subject_key FROM hub_delivery
          WHERE workspace_id = $1 AND listener = $2 AND status = 'pending'
          GROUP BY listener, workspace_id, subject_key
          ORDER BY min(created_at)`,
        [workspaceId, listener],
        keyOf,
      ),

    checkPaused: async (workspaceId, listener) =>
      ((
        await pool.query(
          `SELECT 1 FROM workflow
            WHERE workspace_id = $1 AND preset_key = $2 AND owner_kind = 'system'
              AND status = 'paused'
            LIMIT 1`,
          [workspaceId, checkKey(listener)],
        )
      ).rowCount ?? 0) > 0,

    staleListenerStates: async (listeners, limit) =>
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
          ),

    reconcileIn: async (state, daily, at, rebuild) => {
      await prisma.transaction(async (tx) => {
        await rebuild(tx);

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
      });
    },

    workspaces: () =>
      many(pool, "SELECT id FROM workspace ORDER BY id", [], (row: { id: string }) => row.id),

    clockRows: async (from, to) =>
      (await many(pool, CLOCK_ROWS, [from, to], (row: ClockDbRow) => row)).flatMap(clockRowOf),

    dayWorkspaces: () =>
      many(
        pool,
        "SELECT DISTINCT workspace_id FROM framework WHERE status = 'active' ORDER BY workspace_id",
        [],
        (row: { workspace_id: string }) => row.workspace_id,
      ),
  };
}
