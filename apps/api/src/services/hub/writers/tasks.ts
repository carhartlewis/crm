import type { TaskOp } from "@comp/compliance/tasks";
import { isOneOf, TASK_PRIORITIES } from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import type { DbTx } from "../../txid.ts";
import {
  completeHubTask,
  type HubTaskValues,
  insertHubTask,
  lockHubTask,
  reassignHubTasks,
  refreshHubTask,
} from "./columns.ts";
import { sameTime, type WriteScope } from "./scope.ts";

/**
 * `TaskWriter` (spec 8.4.1): the only writer of hub tasks. It upserts on `(workspace_id, producer,
 * subject_ref)`: a missing task is inserted with ON CONFLICT DO NOTHING, then the row of the key is
 * locked before it changes. A closed task of the same rule and subject opens again.
 */

/** The producer of every task the `tasks` listener opens. */
export const HUB_TASK_PRODUCER = "hub:tasks";

export interface TaskWrites {
  readonly opened: number;
  readonly closed: number;
  readonly moved: number;
}

const valuesOf = (task: Extract<TaskOp, { op: "ensure" }>["task"]): HubTaskValues => ({
  title: task.title,
  priority: task.priority,
  assigneeUserId: task.assigneeUserId,
  dueAt: task.dueAt,
  closesWhen: task.closesWhen,
  controlId: task.links.controlId ?? null,
  evidenceId: task.links.evidenceId ?? null,
  riskId: task.links.riskId ?? null,
  personId: task.links.personId ?? null,
  vendorId: task.links.vendorId ?? null,
  policyId: task.links.policyId ?? null,
});

export async function applyTaskOps(
  tx: DbTx,
  scope: WriteScope,
  ops: readonly TaskOp[],
  producer: `hub:${string}` = HUB_TASK_PRODUCER,
): Promise<TaskWrites> {
  const { workspaceId, now } = scope;
  const writes = { opened: 0, closed: 0, moved: 0 };

  for (const op of ops) {
    if (op.op === "reassign") {
      // oxlint-disable-next-line no-await-in-loop -- one operation after another, in order.
      writes.moved += await reassignHubTasks(tx, workspaceId, op.controlId, op.assigneeUserId);
      continue;
    }

    if (op.op === "close") {
      // oxlint-disable-next-line no-await-in-loop -- as above.
      const task = await lockHubTask(tx, workspaceId, producer, op.subjectRef);

      // oxlint-disable-next-line no-await-in-loop -- as above.
      if (!task || !(await completeHubTask(tx, task.id, now))) continue;

      writes.closed += 1;

      // oxlint-disable-next-line no-await-in-loop -- as above.
      await scope.emit({ type: "task.completed", subjectId: task.id, payload: { producer } });
      continue;
    }

    const values = valuesOf(op.task);
    const priority = isOneOf(TASK_PRIORITIES, op.task.priority) ? op.task.priority : "normal";

    // oxlint-disable-next-line no-await-in-loop -- as above.
    const inserted = await insertHubTask(tx, {
      ...values,
      id: createId(ID_PREFIXES.task),
      workspaceId,
      producer,
      subjectRef: op.task.subjectRef,
    });

    if (inserted) {
      writes.opened += 1;

      // oxlint-disable-next-line no-await-in-loop -- as above.
      await scope.emit({
        type: "task.created",
        subjectId: inserted,
        payload: { producer, priority },
      });
      continue;
    }

    // oxlint-disable-next-line no-await-in-loop -- as above.
    const task = await lockHubTask(tx, workspaceId, producer, op.task.subjectRef);

    if (!task) continue;

    const reopen = task.status === "done" || task.status === "canceled";

    // A task that moves to another control follows it to that control's owner.
    const moved = values.controlId !== null && task.controlId !== values.controlId;

    const same =
      task.title === values.title &&
      task.priority === values.priority &&
      sameTime(task.dueAt, values.dueAt) &&
      task.closesWhen === values.closesWhen &&
      !moved;

    if (!reopen && same) continue;

    // oxlint-disable-next-line no-await-in-loop -- as above.
    await refreshHubTask(tx, task.id, values, reopen, moved);

    if (!reopen) continue;

    writes.opened += 1;

    // oxlint-disable-next-line no-await-in-loop -- as above.
    await scope.emit({ type: "task.created", subjectId: task.id, payload: { producer, priority } });
  }

  return writes;
}
