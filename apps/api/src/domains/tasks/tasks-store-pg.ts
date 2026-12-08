import { assignItems, isTaskKindRef, itemsOfValue } from "@comp/compliance/tasks";
import { isHubProducer } from "@comp/core/compliance";
import { ID_PREFIXES } from "@comp/core/ids";
import { TASK_FIELDS } from "@comp/core/records";
import {
  fieldValue,
  forbidden,
  invalid,
  notFound,
  parseTime,
  requiredValue,
  requireId,
} from "../compliance/context.ts";
import { type ComplianceDeps, complianceWrite, requireMember } from "../compliance/context-pg.ts";
import { lockKindTask } from "../hub/writers/columns/task-columns-pg.ts";
import { HUB_TASK_PRODUCER } from "../hub/writers/tasks-pg.ts";
import type { DbTx } from "../../platform/txid.ts";
import type { LinkedRecords } from "./tasks.ts";
import type { TasksStoreService } from "./tasks-store.ts";

/**
 * The Postgres adapter of `TasksStore`: each call is one compliance transaction. The hub's task
 * lock is an effect, which `ctx.run` runs inside the transaction.
 */

const description = (value: string | null | undefined) =>
  fieldValue(TASK_FIELDS.description, value);

/** The id when its record exists in the workspace; null for none. */
async function linked(
  id: string | null | undefined,
  exists: (id: string) => Promise<object | null>,
  what: string,
) {
  if (!id) return null;

  if (!(await exists(id))) throw notFound(what);

  return id;
}

/** Each linked record must be in the workspace; returns the columns to write. */
async function links(tx: DbTx, workspaceId: string, input: LinkedRecords) {
  const orm = tx.orm.public;

  return {
    controlId: await linked(
      input.control_id,
      (id) => orm.Control.where({ workspaceId, id }).first(),
      "control",
    ),
    evidenceId: await linked(
      input.evidence_id,
      (id) => orm.Evidence.where({ workspaceId, id }).first(),
      "evidence item",
    ),
    riskId: await linked(
      input.risk_id,
      (id) => orm.Risk.where({ workspaceId, id }).first(),
      "risk",
    ),
    personId: await linked(
      input.person_id,
      (id) => orm.Person.where({ workspaceId, id }).first(),
      "person",
    ),
    vendorId: await linked(
      input.vendor_id,
      (id) => orm.Vendor.where({ workspaceId, id }).first(),
      "vendor",
    ),
    policyId: await linked(
      input.policy_id,
      (id) => orm.Policy.where({ workspaceId, id }).first(),
      "policy",
    ),
    ...(await frameworkLinks(tx, workspaceId, input)),
  };
}

/**
 * A task's framework and requirement (ADR 0067): each must be in the workspace, and a requirement
 * must belong to the framework named with it. A requirement alone ties the task to its framework
 * too.
 */
async function frameworkLinks(
  tx: DbTx,
  workspaceId: string,
  input: Pick<LinkedRecords, "framework_id" | "requirement_id">,
) {
  const orm = tx.orm.public;

  const frameworkId = await linked(
    input.framework_id,
    (id) => orm.Framework.where({ workspaceId, id }).first(),
    "framework",
  );

  const requirement = input.requirement_id
    ? await orm.Requirement.where({ workspaceId, id: input.requirement_id }).first()
    : null;

  if (input.requirement_id && !requirement) throw notFound("requirement");

  if (requirement && frameworkId && requirement.frameworkId !== frameworkId) {
    throw invalid("That requirement belongs to another framework.");
  }

  return {
    frameworkId: frameworkId ?? requirement?.frameworkId ?? null,
    requirementId: requirement?.id ?? null,
  };
}

export function pgTasksStore(deps: ComplianceDeps): TasksStoreService {
  const write = complianceWrite(deps);

  return {
    create: (actor, input, origin) =>
      write(actor, "create task", async ({ tx, caller, event }) => {
        const { workspaceId } = caller;
        const id = requireId(ID_PREFIXES.task, input.id, "task");
        const known = await tx.orm.public.Task.where({ id }).first();

        if (known) {
          if (known.workspaceId !== workspaceId) throw invalid("That task id is taken.");

          return;
        }

        const priority = input.priority ?? "normal";

        await tx.orm.public.Task.create({
          id,
          workspaceId,
          title: requiredValue(TASK_FIELDS.title, input.title),
          description: description(input.description) ?? null,
          status: "open",
          priority,
          assigneeUserId: await requireMember(tx, workspaceId, input.assignee_user_id ?? null),
          dueAt: parseTime(input.due_at, "The due date") ?? null,
          producer: origin,
          ...(await links(tx, workspaceId, input)),
          createdById: caller.userId,
        });

        await event({
          type: "task.created",
          subjectId: id,
          payload: { producer: origin, priority },
        });
      }),

    update: (actor, id, input) =>
      write(actor, "update task", async ({ tx, caller, now, event, run }) => {
        const { workspaceId } = caller;
        const task = await tx.orm.public.Task.where({ workspaceId, id }).first();

        if (!task) throw notFound("task");

        const hub = isHubProducer(task.producer);

        if (hub && (input.status === "done" || input.status === "canceled")) {
          throw forbidden(
            `This task closes by itself. ${task.closesWhen ?? "It closes when its source is resolved."}`,
          );
        }

        if (hub && input.archived !== undefined) {
          throw forbidden("A task the hub opened cannot be archived; it closes with its source.");
        }

        // Only the `tasks` listener opens kind tasks.
        const kind = task.producer === HUB_TASK_PRODUCER && isTaskKindRef(task.subjectRef);

        if (kind && (input.due_at !== undefined || input.priority !== undefined)) {
          throw forbidden("This task takes its due date and priority from its items.");
        }

        const status = input.status ?? task.status;
        const completing = status === "done" && task.status !== "done";

        // A requirement left out stays while the framework does; a framework left out follows a
        // requirement given, else stays.
        const keepsRequirement =
          input.framework_id === undefined || input.framework_id === task.frameworkId;

        const framework =
          input.framework_id === undefined && input.requirement_id === undefined
            ? { frameworkId: task.frameworkId, requirementId: task.requirementId }
            : await frameworkLinks(tx, workspaceId, {
                framework_id:
                  input.framework_id !== undefined
                    ? input.framework_id
                    : input.requirement_id
                      ? undefined
                      : task.frameworkId,
                requirement_id:
                  input.requirement_id === undefined
                    ? keepsRequirement
                      ? task.requirementId
                      : null
                    : input.requirement_id,
              });

        const closed = status === "done" || status === "canceled";

        await tx.orm.public.Task.where({ id }).update({
          title:
            input.title === undefined ? task.title : requiredValue(TASK_FIELDS.title, input.title),
          description:
            input.description === undefined
              ? task.description
              : (description(input.description) ?? null),
          status,
          priority: input.priority ?? task.priority,
          assigneeUserId:
            input.assignee_user_id === undefined
              ? task.assigneeUserId
              : await requireMember(tx, workspaceId, input.assignee_user_id),
          dueAt:
            input.due_at === undefined
              ? task.dueAt
              : (parseTime(input.due_at, "The due date") ?? null),
          completedAt: closed ? (task.completedAt ?? now) : null,
          completedById: closed ? (task.completedById ?? caller.userId) : null,
          archivedAt:
            input.archived === undefined
              ? task.archivedAt
              : input.archived
                ? (task.archivedAt ?? now)
                : null,
          ...framework,
          updatedAt: now,
        });

        // TaskWriter locks the row it changes, so the items are read under the same lock.
        if (kind && input.assignee_user_id !== undefined) {
          const assignee = await requireMember(tx, workspaceId, input.assignee_user_id);

          const locked = await run(
            lockKindTask(tx, workspaceId, HUB_TASK_PRODUCER, task.subjectRef ?? ""),
          );

          await tx.orm.public.Task.where({ id }).update({
            items: assignItems(itemsOfValue(locked?.items), assignee),
          });
        }

        if (completing) {
          await event({
            type: "task.completed",
            subjectId: id,
            payload: { producer: task.producer },
          });
        }
      }),
  };
}
