/** Dispatch on Postgres (ADR 0054, spec 8.1): one page of events in one transaction. */
import type { StoredEvent } from "@comp/core/events";
import type { Pool } from "pg";
import {
  createdFrom,
  type Db,
  insertRunRows,
  listeningFrom,
  many,
  transaction,
  triggerOf,
  workflowsWithVersions,
} from "../../workflows/workflow-store-pg.ts";
import type { EventRow, ListeningTrigger, NewRun } from "../../workflows/workflow-store.ts";
import type { CheckTarget, ClaimedPage, DeliveryRoute } from "../hub-store.ts";
import { checkKey, type KeyDbRow, keyOf, lockKey, storedOf } from "./rows-pg.ts";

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

/** `HubStore.claimEvents`: `newId` makes the delivery ids. */
export const claimEvents = (
  pool: Pool,
  newId: () => string,
  limit: number,
  plan: (event: EventRow, listening: readonly ListeningTrigger[]) => readonly NewRun[],
  route: (event: StoredEvent) => readonly DeliveryRoute[],
  planCheck: (event: EventRow, check: CheckTarget) => NewRun | null,
): Promise<ClaimedPage> =>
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
  });
