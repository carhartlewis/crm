import { assignItems, isTaskKindRef, itemsOfValue } from "@comp/compliance/tasks";
import { isHubProducer, type TaskPriority, type TaskStatus } from "@comp/core/compliance";
import { ID_PREFIXES } from "@comp/core/ids";
import { TASK_FIELDS } from "@comp/core/records";
import { Context, Effect, Layer } from "effect";
import { ComplianceKit } from "./compliance/ComplianceKit.ts";
import {
  type ComplianceDeps,
  type ComplianceError,
  complianceWrite,
  fieldValue,
  forbidden,
  invalid,
  notFound,
  type Origin,
  parseTime,
  requiredValue,
  requireId,
  requireMember,
  txidOf,
} from "./compliance/context.ts";
import type { Actor } from "./record-writes.ts";
import { lockKindTask } from "./hub/writers/columns.ts";
import { HUB_TASK_PRODUCER } from "./hub/writers/tasks.ts";
import type { DbTx } from "./txid.ts";

/**
 * Tasks (spec 4.4, 8.4.1, 12). Members create and edit their own tasks; a hub task can be
 * reassigned and rescheduled, but it closes only with its source, so it refuses `done`,
 * `canceled` and archiving. A hub task (ADR 0059) takes its due date and priority from its
 * items; reassigning it reassigns its items too.
 */

export interface LinkedRecords {
  readonly control_id?: string | null | undefined;
  readonly evidence_id?: string | null | undefined;
  readonly risk_id?: string | null | undefined;
  readonly person_id?: string | null | undefined;
  readonly vendor_id?: string | null | undefined;
  readonly policy_id?: string | null | undefined;
}

export interface CreateTaskInput extends LinkedRecords {
  readonly id: string;
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly assignee_user_id?: string | null | undefined;
  readonly due_at?: string | null | undefined;
}

export interface UpdateTaskInput {
  readonly title?: string | undefined;
  readonly description?: string | null | undefined;
  readonly status?: TaskStatus | undefined;
  readonly priority?: TaskPriority | undefined;
  readonly assignee_user_id?: string | null | undefined;
  readonly due_at?: string | null | undefined;
  readonly archived?: boolean | undefined;
}

type Written = Effect.Effect<{ readonly txid: number }, ComplianceError>;

export interface TasksService {
  readonly create: (actor: Actor, input: CreateTaskInput, origin?: Origin) => Written;
  readonly update: (actor: Actor, id: string, input: UpdateTaskInput) => Written;
}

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
  };
}

export function makeTasks(deps: ComplianceDeps): TasksService {
  const write = complianceWrite(deps);

  return {
    create: (actor, input, origin = "member") =>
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
      }).pipe(Effect.map(txidOf)),

    update: (actor, id, input) =>
      write(actor, "update task", async ({ tx, caller, now, event }) => {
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
          updatedAt: now,
        });

        // TaskWriter locks the row it changes, so the items are read under the same lock.
        if (kind && input.assignee_user_id !== undefined) {
          const assignee = await requireMember(tx, workspaceId, input.assignee_user_id);

          const locked = await lockKindTask(
            tx,
            workspaceId,
            HUB_TASK_PRODUCER,
            task.subjectRef ?? "",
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
      }).pipe(Effect.map(txidOf)),
  };
}

export class Tasks extends Context.Service<Tasks, TasksService>()("@comp/api/services/Tasks") {
  static readonly layer = Layer.effect(
    Tasks,
    Effect.gen(function* () {
      return makeTasks(yield* ComplianceKit);
    }),
  ).pipe(Layer.provide(ComplianceKit.layer));
}
