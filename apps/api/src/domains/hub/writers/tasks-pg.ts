import {
  applyItemOps,
  itemsOfValue,
  kindTaskFigures,
  reassignItems,
  type TaskKind,
  taskKindOf,
  taskKindRef,
  type TaskOp,
} from "@comp/compliance/tasks";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { Effect } from "effect";
import type { DbTx } from "../../../platform/txid.ts";
import {
  completeKindTask,
  insertKindTask,
  type KindTaskValues,
  lockKindTask,
  openKindTasks,
  refreshKindTask,
  retireRecordTasks,
  writeKindItems,
} from "./columns/task-columns-pg.ts";
import { emitEvent, type WriteScope } from "./emit-pg.ts";
import { sameTime } from "./scope.ts";

/**
 * `TaskWriter` (spec 8.4.1, ADR 0059): the only writer of hub tasks. A hub task is one task per
 * kind of work (`subject_ref = kind:<key>`); the rules' operations add, update and remove its
 * items, the open records it covers. The writer locks the kind's row, applies the operations to
 * its items, and opens the task with its first item and closes it with its last. It shows the
 * earliest due date and most urgent priority of its items. `task.created` and `task.completed`
 * mark the task opening and closing; `task.items_changed` tells `task-words` that an open task
 * covers other records now.
 */

/** The producer of every task the `tasks` listener opens. */
export const HUB_TASK_PRODUCER = "hub:tasks";

export interface TaskWrites {
  /** Items opened and closed: one per record. */
  readonly opened: number;
  readonly closed: number;
  readonly moved: number;
}

type ItemOp = Exclude<TaskOp, { op: "reassign" }>;

const isOpen = (status: string) => status === "open" || status === "in_progress";

/** Applies one kind's operations to its task. */
const applyKind = Effect.fnUntraced(function* (
  tx: DbTx,
  scope: WriteScope,
  producer: `hub:${string}`,
  kind: TaskKind,
  ops: readonly ItemOp[],
) {
  const { workspaceId, now } = scope;
  const subjectRef = taskKindRef(kind.key);
  const task = yield* lockKindTask(tx, workspaceId, producer, subjectRef);
  const open = task !== null && isOpen(task.status);
  const before = open ? itemsOfValue(task.items) : [];
  const changes = applyItemOps(before, ops, now);
  const { items } = changes;

  if (items.length === 0) {
    if (task && open && (yield* completeKindTask(tx, task.id, now))) {
      yield* emitEvent(scope, {
        type: "task.completed",
        subjectId: task.id,
        payload: { producer },
      });
    }

    return changes;
  }

  const figures = kindTaskFigures(items);

  const values: KindTaskValues = {
    title: kind.title,
    closesWhen: kind.closesWhen,
    priority: figures.priority,
    dueAt: figures.dueAt,
    assigneeUserId: figures.assigneeUserId,
    items,
  };

  if (!task) {
    const id = createId(ID_PREFIXES.task);

    if (yield* insertKindTask(tx, { ...values, id, workspaceId, producer, subjectRef })) {
      yield* emitEvent(scope, {
        type: "task.created",
        subjectId: id,
        payload: { producer, priority: figures.priority },
      });
    }

    return changes;
  }

  const same =
    open &&
    JSON.stringify(before) === JSON.stringify(items) &&
    task.priority === values.priority &&
    sameTime(task.dueAt, values.dueAt ? new Date(values.dueAt) : null) &&
    task.closesWhen === values.closesWhen;

  if (same) return changes;

  yield* refreshKindTask(tx, task.id, values, !open);

  if (!open) {
    yield* emitEvent(scope, {
      type: "task.created",
      subjectId: task.id,
      payload: { producer, priority: figures.priority },
    });
  } else if (changes.changed) {
    yield* emitEvent(scope, {
      type: "task.items_changed",
      subjectId: task.id,
      payload: { producer },
    });
  }

  return changes;
});

export const applyTaskOps = Effect.fn("TaskWriter.apply")(function* (
  tx: DbTx,
  scope: WriteScope,
  ops: readonly TaskOp[],
  producer: `hub:${string}` = HUB_TASK_PRODUCER,
) {
  const writes = { opened: 0, closed: 0, moved: 0 };
  const kinds = new Map<string, { kind: TaskKind; ops: ItemOp[] }>();

  for (const op of ops) {
    if (op.op === "reassign") continue;

    const kind = taskKindOf(op.op === "close" ? op.subjectRef : op.task.subjectRef);

    if (!kind) continue;

    const entry = kinds.get(kind.key);

    if (entry) entry.ops.push(op);
    else kinds.set(kind.key, { kind, ops: [op] });
  }

  // In key order, so two deliveries lock kind rows in the same order.
  for (const key of [...kinds.keys()].toSorted()) {
    const entry = kinds.get(key);

    if (!entry) continue;

    const changes = yield* applyKind(tx, scope, producer, entry.kind, entry.ops);

    writes.opened += changes.opened;
    writes.closed += changes.closed;
  }

  const reassigns = ops.flatMap((op) => (op.op === "reassign" ? [op] : []));

  if (reassigns.length === 0) return writes satisfies TaskWrites;

  // Each open task is locked in `subject_ref` order, as `applyKind` locks them.
  for (const open of yield* openKindTasks(tx, scope.workspaceId, producer)) {
    const task = yield* lockKindTask(tx, scope.workspaceId, producer, open.subjectRef);

    if (!task || !isOpen(task.status)) continue;

    let items = itemsOfValue(task.items);
    let moved = false;

    for (const op of reassigns) {
      const next = reassignItems(items, op.controlId, op.assigneeUserId);

      if (next) {
        items = next;
        moved = true;
      }
    }

    if (!moved) continue;

    yield* writeKindItems(tx, task.id, items);
    writes.moved += 1;
  }

  return writes satisfies TaskWrites;
});

/**
 * The open items of every kind task, for rules that read what is open: reconcile, and rules that
 * count from when an item opened. A read: the subject's lock already orders its deliveries.
 */
export const openItems = (
  tx: DbTx,
  workspaceId: string,
  producer: `hub:${string}` = HUB_TASK_PRODUCER,
) =>
  openKindTasks(tx, workspaceId, producer).pipe(
    Effect.map((tasks) => tasks.flatMap((task) => itemsOfValue(task.items))),
  );

/** Retires the per-record hub tasks from before ADR 0059; reconcile calls it. */
export const retireOldTasks = (
  tx: DbTx,
  scope: WriteScope,
  producer: `hub:${string}` = HUB_TASK_PRODUCER,
) => retireRecordTasks(tx, scope.workspaceId, producer, scope.now);
