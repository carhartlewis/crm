import { isTaskKindRef, itemsOfValue, type TaskItem } from "@comp/compliance/tasks";
import { TASKS_SYNC_PATH } from "@comp/core/api";
import { isHubProducer } from "@comp/core/compliance";
import { createId, ID_PREFIXES } from "@comp/core/ids";
import { mutationOptions } from "@tanstack/react-query";
import { syncedRecords } from "../synced-records.ts";
import type { Framework, Task } from "./rows.ts";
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

/**
 * A hub task: one task per kind of work, such as "Publish and approve policies", with its open
 * records as `items` (ADR 0059). The per-record hub tasks from before it are never listed.
 */
export const isKindTask = (task: Pick<Task, "producer" | "subject_ref">) =>
  isHubTask(task) && isTaskKindRef(task.subject_ref);

/** The tasks a list shows: member tasks and kind tasks. */
export const listedTasks = (tasks: readonly Task[]) =>
  tasks.filter((task) => !isHubTask(task) || isKindTask(task));

/** A kind task's open records, by due date; none for a member task. */
export const taskItems = (task: Pick<Task, "items">): readonly TaskItem[] =>
  itemsOfValue(task.items);

/** Whether an open listed task is the viewer's: theirs, or one with an open record of theirs. */
export function isMyOpenTask(task: Task, userId: string) {
  if (!isOpenTask(task)) return false;

  return (
    task.assignee_user_id === userId ||
    taskItems(task).some((item) => item.assignee_user_id === userId)
  );
}

/** The viewer's open tasks: the Tasks tab's count (spec 4.2). */
export function myOpenTasks(tasks: readonly Task[], userId: string) {
  return listedTasks(tasks).filter((task) => isMyOpenTask(task, userId)).length;
}

/**
 * The active frameworks a task is about, for the Tasks list's column and filter: the framework it
 * links (set with its requirement too, ADR 0067) first, then the frameworks that map its control,
 * or a kind task's records' controls. `frameworksOf` is `frameworksByControl`.
 */
export function taskFrameworks(
  task: Pick<Task, "producer" | "subject_ref" | "items" | "control_id" | "framework_id">,
  frameworksById: ReadonlyMap<string, Framework>,
  frameworksOf: ReadonlyMap<string, readonly Framework[]>,
): readonly Framework[] {
  const linked = task.framework_id ? frameworksById.get(task.framework_id) : undefined;

  const controlIds = isKindTask(task)
    ? taskItems(task).flatMap((item) => (item.control_id ? [item.control_id] : []))
    : task.control_id
      ? [task.control_id]
      : [];

  return [
    ...new Map(
      [
        ...(linked?.status === "active" ? [linked] : []),
        ...controlIds.flatMap((id) => frameworksOf.get(id) ?? []),
      ].map((framework) => [framework.id, framework]),
    ).values(),
  ];
}

/** A row of a record's Tasks tab: a member task, or one open record of a kind task. */
export interface RecordTaskRow {
  /** Unique in the list. */
  readonly key: string;
  /** The task its sheet opens. */
  readonly taskId: string;
  readonly title: string;
  readonly status: string;
  readonly assignee_user_id: string | null;
  readonly due_at: string | null;
  readonly subject_ref: string | null;
  readonly control_id: string | null;
  readonly person_id: string | null;
  readonly vendor_id: string | null;
  readonly policy_id: string | null;
}

/**
 * The tasks about records, for their sheets: each member task that is not archived, and each
 * open record of every open kind task, as rows that open their task.
 */
export function recordTaskRows(tasks: readonly Task[]): readonly RecordTaskRow[] {
  return listedTasks(tasks).flatMap((task): RecordTaskRow[] => {
    if (task.archived_at) return [];

    if (!isKindTask(task)) {
      return [
        {
          key: task.id,
          taskId: task.id,
          title: task.title,
          status: task.status,
          assignee_user_id: task.assignee_user_id,
          due_at: task.due_at,
          subject_ref: task.subject_ref,
          control_id: task.control_id,
          person_id: task.person_id,
          vendor_id: task.vendor_id,
          policy_id: task.policy_id,
        },
      ];
    }

    if (!isOpenTask(task)) return [];

    return taskItems(task).map((item) => ({
      key: `${task.id}:${item.ref}`,
      taskId: task.id,
      title: item.title,
      status: "open",
      assignee_user_id: item.assignee_user_id,
      due_at: item.due_at,
      subject_ref: item.ref,
      control_id: item.control_id,
      person_id: item.person_id,
      vendor_id: item.vendor_id,
      policy_id: item.policy_id,
    }));
  });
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
    items: [],
    words_basis: null,
    control_id: input.control_id ?? null,
    evidence_id: null,
    risk_id: input.risk_id ?? null,
    person_id: input.person_id ?? null,
    vendor_id: input.vendor_id ?? null,
    policy_id: input.policy_id ?? null,
    framework_id: null,
    requirement_id: null,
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
