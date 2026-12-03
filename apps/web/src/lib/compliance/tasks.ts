import { TASKS_SYNC_PATH } from "@comp/core/api";
import { isHubProducer } from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { mutationOptions } from "@tanstack/react-query";
import { syncedRecords } from "../synced-records.ts";
import type { Task } from "./rows.ts";
import { archivedFlag, patchOf } from "./write.ts";

/** The columns a member changes (`UpdateTask`). */
const EDITABLE = [
  "title",
  "description",
  "status",
  "priority",
  "assignee_user_id",
  "due_at",
] as const;

/** The records a task can link to. */
const LINKS = [
  "control_id",
  "evidence_id",
  "risk_id",
  "person_id",
  "vendor_id",
  "policy_id",
] as const;

export const tasksCollection = syncedRecords<Task>({
  name: "tasks",
  syncPath: TASKS_SYNC_PATH,
  writePath: "/api/tasks",
  createBody: (row) => ({
    id: row.id,
    title: row.title,
    description: row.description,
    priority: row.priority,
    assignee_user_id: row.assignee_user_id,
    due_at: row.due_at,
    ...patchOf(row, LINKS),
  }),
  patchBody: (changes) => ({ ...patchOf(changes, EDITABLE), ...archivedFlag(changes) }),
});

export type TasksCollection = ReturnType<typeof tasksCollection>;

/** A task the hub opens and closes: members can reassign it but not complete or archive it. */
export const isHubTask = (task: Pick<Task, "producer">) => isHubProducer(task.producer);

/** Whether a task still needs doing. */
export const isOpenTask = (task: Pick<Task, "status" | "archived_at">) =>
  task.archived_at === null && (task.status === "open" || task.status === "in_progress");

/** The viewer's open tasks: the Tasks tab's count (spec 4.2). */
export function myOpenTasks(tasks: readonly Task[], userId: string) {
  return tasks.filter((task) => task.assignee_user_id === userId && isOpenTask(task)).length;
}

export interface TaskInput {
  readonly title: string;
  readonly description: string | null;
  readonly assignee_user_id: string | null;
  readonly due_at: string | null;
  readonly priority?: string;
  readonly control_id?: string | null;
  readonly risk_id?: string | null;
  readonly person_id?: string | null;
  readonly vendor_id?: string | null;
  readonly policy_id?: string | null;
}

export function newTask(workspaceId: string, userId: string, input: TaskInput): Task {
  const now = new Date().toISOString();

  return {
    id: createId(ID_PREFIXES.task),
    workspace_id: workspaceId,
    title: input.title,
    description: input.description,
    status: "open",
    priority: input.priority ?? "normal",
    assignee_user_id: input.assignee_user_id,
    due_at: input.due_at,
    producer: "member",
    subject_ref: null,
    closes_when: null,
    control_id: input.control_id ?? null,
    evidence_id: null,
    risk_id: input.risk_id ?? null,
    person_id: input.person_id ?? null,
    vendor_id: input.vendor_id ?? null,
    policy_id: input.policy_id ?? null,
    created_by_id: userId,
    completed_at: null,
    completed_by_id: null,
    archived_at: null,
    created_at: now,
    updated_at: now,
  };
}

export const createTaskMutation = mutationOptions({
  mutationKey: ["tasks", "create"],
  mutationFn: async (args: {
    collection: TasksCollection;
    workspaceId: string;
    userId: string;
    input: TaskInput;
  }) => {
    const row = newTask(args.workspaceId, args.userId, args.input);

    await args.collection.insert(row).when("settled");

    return row.id;
  },
});
