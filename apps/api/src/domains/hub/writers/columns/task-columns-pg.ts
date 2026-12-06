import { Effect } from "effect";
import { type StoreError, storeCall } from "../../../../platform/failures.ts";
import type { DbTx } from "../../../../platform/txid.ts";
import { json, JSONB, TEXT, TIME } from "./values.ts";

/** Hub tasks (`TaskWriter`, ADR 0059). */

/** A kind task, locked (ADR 0059). */
export interface LockedKindTask {
  readonly id: string;
  readonly subjectRef: string;
  readonly status: string;
  readonly title: string;
  readonly priority: string;
  readonly dueAt: Date | null;
  readonly closesWhen: string | null;
  /** The stored `items`, unread: `itemsOfValue` decodes it. */
  readonly items: unknown;
  readonly wordsBasis: string | null;
}

const KIND_TASK_ROW = {
  id: TEXT,
  subject_ref: TEXT,
  status: TEXT,
  title: TEXT,
  priority: TEXT,
  due_at: TIME,
  closes_when: TEXT,
  items: JSONB,
  words_basis: TEXT,
} as const;

const lockedOf = (row: {
  id: string;
  subject_ref: string;
  status: string;
  title: string;
  priority: string;
  due_at: Date | null;
  closes_when: string | null;
  items: unknown;
  words_basis: string | null;
}): LockedKindTask => ({
  id: row.id,
  subjectRef: row.subject_ref,
  status: row.status,
  title: row.title,
  priority: row.priority,
  dueAt: row.due_at,
  closesWhen: row.closes_when,
  items: row.items,
  wordsBasis: row.words_basis,
});

/** Locks the task of a kind (spec 8.3); null when the kind has no task yet. */
export const lockKindTask = (
  tx: DbTx,
  workspaceId: string,
  producer: `hub:${string}`,
  subjectRef: string,
): Effect.Effect<LockedKindTask | null, StoreError> =>
  storeCall("hub.lockKindTask", async () => {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, subject_ref, status, title, priority, due_at, closes_when, items,
          words_basis FROM task
        WHERE workspace_id = ${workspaceId} AND producer = ${producer}
          AND subject_ref = ${subjectRef}
        FOR UPDATE`
        .returnsRow(KIND_TASK_ROW)
        .build(),
    );

    const row = [...rows][0];

    return row ? lockedOf(row) : null;
  });

/**
 * Every open kind task of a producer, unlocked: a writer locks each one with `lockKindTask`, in
 * `subject_ref` order, before it changes it.
 */
export const openKindTasks = (
  tx: DbTx,
  workspaceId: string,
  producer: `hub:${string}`,
): Effect.Effect<readonly LockedKindTask[], StoreError> =>
  storeCall("hub.openKindTasks", async () => {
    const rows = await tx.query(
      tx.raw.sql`SELECT id, subject_ref, status, title, priority, due_at, closes_when, items,
          words_basis FROM task
        WHERE workspace_id = ${workspaceId} AND producer = ${producer}
          AND starts_with(subject_ref, 'kind:') AND status IN ('open', 'in_progress')
        ORDER BY subject_ref`
        .returnsRow(KIND_TASK_ROW)
        .build(),
    );

    return [...rows].map(lockedOf);
  });

export interface KindTaskValues {
  readonly title: string;
  readonly closesWhen: string;
  readonly priority: string;
  readonly dueAt: string | null;
  readonly assigneeUserId: string | null;
  readonly items: readonly unknown[];
}

/** Opens the task of a kind with its first items; null when it exists already. */
export const insertKindTask = (
  tx: DbTx,
  row: KindTaskValues & {
    readonly id: string;
    readonly workspaceId: string;
    readonly producer: `hub:${string}`;
    readonly subjectRef: string;
  },
) => {
  const record = json({
    id: row.id,
    workspace_id: row.workspaceId,
    title: row.title,
    priority: row.priority,
    assignee_user_id: row.assigneeUserId,
    due_at: row.dueAt,
    producer: row.producer,
    subject_ref: row.subjectRef,
    closes_when: row.closesWhen,
    items: row.items,
  });

  return storeCall("hub.insertKindTask", async () => {
    const rows = await tx.query(
      tx.raw.sql`INSERT INTO task (id, workspace_id, title, status, priority, assignee_user_id,
          due_at, producer, subject_ref, closes_when, items, created_at, updated_at)
        SELECT r.id, r.workspace_id, r.title, 'open', r.priority, r.assignee_user_id, r.due_at,
               r.producer, r.subject_ref, r.closes_when, r.items, now(), now()
          FROM jsonb_to_record(${record}::jsonb) AS r(id text, workspace_id text, title text,
               priority text, assignee_user_id text, due_at timestamptz, producer text,
               subject_ref text, closes_when text, items jsonb)
        ON CONFLICT (workspace_id, producer, subject_ref) WHERE subject_ref IS NOT NULL DO NOTHING
        RETURNING id`
        .returnsRow({ id: TEXT })
        .build(),
    );

    return [...rows][0]?.id ?? null;
  });
};

/**
 * Writes a locked kind task's items and what it shows from them. A closed one opens again, for
 * its first item's assignee, with the fixed words until the agent writes new ones; an open one
 * keeps the assignee a member chose and the agent's words.
 */
export const refreshKindTask = (tx: DbTx, id: string, values: KindTaskValues, reopen: boolean) => {
  const record = json({
    title: values.title,
    closes_when: values.closesWhen,
    priority: values.priority,
    due_at: values.dueAt,
    assignee_user_id: values.assigneeUserId,
    items: values.items,
    reopen,
  });

  return storeCall("hub.refreshKindTask", () =>
    tx.execute(
      tx.raw.sql`UPDATE task t SET items = r.items, priority = r.priority, due_at = r.due_at,
          title = CASE WHEN r.reopen OR t.words_basis IS NULL THEN r.title ELSE t.title END,
          closes_when = r.closes_when,
          description = CASE WHEN r.reopen THEN NULL ELSE t.description END,
          words_basis = CASE WHEN r.reopen THEN NULL ELSE t.words_basis END,
          status = CASE WHEN r.reopen THEN 'open' ELSE t.status END,
          assignee_user_id = CASE WHEN r.reopen THEN r.assignee_user_id ELSE t.assignee_user_id END,
          completed_at = CASE WHEN r.reopen THEN NULL ELSE t.completed_at END,
          completed_by_id = CASE WHEN r.reopen THEN NULL ELSE t.completed_by_id END,
          archived_at = CASE WHEN r.reopen THEN NULL ELSE t.archived_at END,
          updated_at = now()
         FROM jsonb_to_record(${record}::jsonb) AS r(title text, closes_when text, priority text,
          due_at timestamptz, assignee_user_id text, items jsonb, reopen boolean)
        WHERE t.id = ${id}`
        .affectedCount()
        .build(),
    ),
  ).pipe(Effect.asVoid);
};

/** Completes a locked kind task with no items left; false when it was not open. */
export const completeKindTask = (tx: DbTx, id: string, at: Date) =>
  storeCall("hub.completeKindTask", async () => {
    const rows = await tx.query(
      tx.raw.sql`UPDATE task SET status = 'done', items = '[]'::jsonb,
          completed_at = ${at.toISOString()}::timestamptz, completed_by_id = NULL, updated_at = now()
        WHERE id = ${id} AND status IN ('open', 'in_progress')
        RETURNING id`
        .returnsRow({ id: TEXT })
        .build(),
    );

    return [...rows].length > 0;
  });

/** Writes the items of a locked kind task alone, such as after an owner change. */
export const writeKindItems = (tx: DbTx, id: string, items: readonly unknown[]) =>
  storeCall("hub.writeKindItems", () =>
    tx.execute(
      tx.raw.sql`UPDATE task SET items = ${json(items)}::jsonb, updated_at = now() WHERE id = ${id}`
        .affectedCount()
        .build(),
    ),
  ).pipe(Effect.asVoid);

/** Writes the agent's words for the items they were written for (`task-words`). */
export const writeTaskWords = (
  tx: DbTx,
  id: string,
  words: { readonly title: string; readonly description: string; readonly basis: string },
) =>
  storeCall("hub.writeTaskWords", () =>
    tx.execute(
      tx.raw.sql`UPDATE task SET title = ${words.title}, description = ${words.description},
          words_basis = ${words.basis}, updated_at = now()
        WHERE id = ${id} AND status IN ('open', 'in_progress')`
        .affectedCount()
        .build(),
    ),
  ).pipe(Effect.asVoid);

/**
 * Cancels and archives the open hub tasks of a producer that are not kind tasks: the per-record
 * tasks from before ADR 0059, whose records are now items.
 */
export const retireRecordTasks = (
  tx: DbTx,
  workspaceId: string,
  producer: `hub:${string}`,
  at: Date,
) =>
  storeCall("hub.retireRecordTasks", async () => {
    const rows = await tx.query(
      tx.raw
        .sql`UPDATE task SET status = 'canceled', archived_at = ${at.toISOString()}::timestamptz,
          completed_at = ${at.toISOString()}::timestamptz, updated_at = now()
        WHERE workspace_id = ${workspaceId} AND producer = ${producer}
          AND subject_ref IS NOT NULL AND NOT starts_with(subject_ref, 'kind:')
          AND status IN ('open', 'in_progress')
        RETURNING id`
        .returnsRow({ id: TEXT })
        .build(),
    );

    return [...rows].length;
  });
