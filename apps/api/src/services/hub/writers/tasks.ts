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
import type { DbTx } from "../../txid.ts";
import {
  completeKindTask,
  insertKindTask,
  type KindTaskValues,
  lockKindTask,
  openKindTasks,
  refreshKindTask,
  retireRecordTasks,
  writeKindItems,
} from "./columns.ts";
import { sameTime, type WriteScope } from "./scope.ts";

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
async function applyKind(
  tx: DbTx,
  scope: WriteScope,
  producer: `hub:${string}`,
  kind: TaskKind,
  ops: readonly ItemOp[],
) {
  const { workspaceId, now } = scope;
  const subjectRef = taskKindRef(kind.key);
  const task = await lockKindTask(tx, workspaceId, producer, subjectRef);
  const open = task !== null && isOpen(task.status);
  const before = open ? itemsOfValue(task.items) : [];
  const changes = applyItemOps(before, ops, now);
  const { items } = changes;

  if (items.length === 0) {
    if (task && open && (await completeKindTask(tx, task.id, now))) {
      await scope.emit({ type: "task.completed", subjectId: task.id, payload: { producer } });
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

    if (await insertKindTask(tx, { ...values, id, workspaceId, producer, subjectRef })) {
      await scope.emit({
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

  await refreshKindTask(tx, task.id, values, !open);

  if (!open) {
    await scope.emit({
      type: "task.created",
      subjectId: task.id,
      payload: { producer, priority: figures.priority },
    });
  } else if (changes.changed) {
    await scope.emit({ type: "task.items_changed", subjectId: task.id, payload: { producer } });
  }

  return changes;
}

export async function applyTaskOps(
  tx: DbTx,
  scope: WriteScope,
  ops: readonly TaskOp[],
  producer: `hub:${string}` = HUB_TASK_PRODUCER,
): Promise<TaskWrites> {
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

    // oxlint-disable-next-line no-await-in-loop -- one kind after another.
    const changes = await applyKind(tx, scope, producer, entry.kind, entry.ops);

    writes.opened += changes.opened;
    writes.closed += changes.closed;
  }

  const reassigns = ops.flatMap((op) => (op.op === "reassign" ? [op] : []));

  if (reassigns.length === 0) return writes;

  // Each open task is locked in `subject_ref` order, as `applyKind` locks them.
  for (const open of await openKindTasks(tx, scope.workspaceId, producer)) {
    // oxlint-disable-next-line no-await-in-loop -- one task after another, in lock order.
    const task = await lockKindTask(tx, scope.workspaceId, producer, open.subjectRef);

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

    // oxlint-disable-next-line no-await-in-loop -- as above.
    await writeKindItems(tx, task.id, items);
    writes.moved += 1;
  }

  return writes;
}

/**
 * The open items of every kind task, for rules that read what is open: reconcile, and rules that
 * count from when an item opened. A read: the subject's lock already orders its deliveries.
 */
export async function openItems(
  tx: DbTx,
  workspaceId: string,
  producer: `hub:${string}` = HUB_TASK_PRODUCER,
) {
  const tasks = await openKindTasks(tx, workspaceId, producer);

  return tasks.flatMap((task) => itemsOfValue(task.items));
}

/** Retires the per-record hub tasks from before ADR 0059; reconcile calls it. */
export const retireOldTasks = (
  tx: DbTx,
  scope: WriteScope,
  producer: `hub:${string}` = HUB_TASK_PRODUCER,
) => retireRecordTasks(tx, scope.workspaceId, producer, scope.now);
